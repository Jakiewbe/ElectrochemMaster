//! Safe constrained series-parallel equivalent circuit expression parser and AST evaluator.
//!
//! Supports `model_key` strings prefixed with `"custom:"`, e.g.:
//! - `"custom:R0 + parallel(R1, Q1) + W1"`
//! - `"custom:R0-(R1||Q1)-(Q2||(R2-Wo1))"`
//!
//! Expressions are compiled **once** into a [`CompiledCircuit`] AST outside the optimizer loop,
//! enforcing element-uniqueness (unless explicitly shared via `@Id` / `shared(Id)`) and a strict
//! cap of `<= 16` distinct elements to prevent ill-conditioned over-parameterization.

use std::collections::HashMap;
use std::f64::consts::PI;

use num_complex::Complex64;

use crate::circuits::{jw_pow, z_cpe, z_tlm_open, z_tlm_short, z_warburg_open, z_warburg_short};
use crate::models::SpectrumData;
use crate::segmentation::detect_segments;

/// Maximum number of distinct circuit elements allowed in a custom expression.
pub const MAX_CUSTOM_ELEMENTS: usize = 16;
/// Maximum parenthesis / `parallel(...)` nesting depth allowed in a custom expression.
pub const MAX_AST_DEPTH: usize = 32;
/// Maximum total AST leaf/group nodes allowed in a custom expression (including `@shared` refs).
pub const MAX_AST_NODES: usize = 64;

/// Supported electrochemical element primitives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ElementKind { R, C, L, Q, W, Wo, Ws, Tlm, Tlms, Tlmf, Tlmsf }

#[derive(Debug, Clone)]
pub struct ElementDef {
    pub id: String,
    pub kind: ElementKind,
    pub param_offset: usize,
    pub param_names: Vec<String>,
}

#[derive(Debug, Clone)]
pub enum CircuitNode {
    Element(usize),
    Series(Vec<CircuitNode>),
    Parallel(Vec<CircuitNode>),
}

#[derive(Debug, Clone)]
pub struct CompiledCircuit {
    pub raw_expr: String,
    pub root: CircuitNode,
    pub elements: Vec<ElementDef>,
    pub param_names: Vec<String>,
    pub bounds_low: Vec<f64>,
    pub bounds_high: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Token { Plus, Minus, PipePipe, LParen, RParen, Comma, At, Ident(String) }

fn tokenize(input: &str) -> Result<Vec<Token>, String> {
    let mut tokens = Vec::new();
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let ch = bytes[i] as char;
        if ch.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        match ch {
            '+' => { tokens.push(Token::Plus); i += 1; }
            '-' => { tokens.push(Token::Minus); i += 1; }
            '(' => { tokens.push(Token::LParen); i += 1; }
            ')' => { tokens.push(Token::RParen); i += 1; }
            ',' => { tokens.push(Token::Comma); i += 1; }
            '@' => { tokens.push(Token::At); i += 1; }
            '|' if i + 1 < bytes.len() && bytes[i + 1] == b'|' => {
                tokens.push(Token::PipePipe);
                i += 2;
            }
            '|' => return Err("非法并联符号 '|'：并联请使用 '||' 或 'parallel(a, b)'。".to_string()),
            c if c.is_ascii_alphabetic() => {
                let start = i;
                while i < bytes.len() && ((bytes[i] as char).is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                tokens.push(Token::Ident(input[start..i].to_string()));
            }
            _ => {
                let snippet: String = input[i..].chars().take(8).collect();
                return Err(format!("自定义电路表达式包含非法字符或语法片段: '{snippet}'"));
            }
        }
    }
    Ok(tokens)
}

fn is_valid_suffix(kind: ElementKind, suffix: &str) -> bool {
    if suffix.is_empty() || (suffix.as_bytes()[0] as char).is_ascii_digit() || (suffix.starts_with('_') && suffix.len() > 1) {
        return true;
    }
    let lower = suffix.to_ascii_lowercase();
    match kind {
        ElementKind::R => matches!(lower.as_str(), "s" | "ct" | "sei" | "ion" | "sol" | "inf" | "blk" | "diff"),
        ElementKind::C => matches!(lower.as_str(), "dl" | "sei" | "blk" | "geo"),
        ElementKind::L => matches!(lower.as_str(), "s" | "lead" | "cab"),
        ElementKind::Q => matches!(lower.as_str(), "dl" | "sei" | "ct" | "blk"),
        _ => false,
    }
}

fn classify_element_ident(ident: &str) -> Result<ElementKind, String> {
    let candidates: &[(&str, ElementKind)] = &[
        ("tlmsf", ElementKind::Tlmsf), ("tlmf", ElementKind::Tlmf), ("tlms", ElementKind::Tlms), ("tlm", ElementKind::Tlm),
        ("wo", ElementKind::Wo), ("ws", ElementKind::Ws),
        ("r", ElementKind::R), ("c", ElementKind::C), ("l", ElementKind::L), ("q", ElementKind::Q), ("w", ElementKind::W),
    ];
    let lower = ident.to_ascii_lowercase();
    for &(prefix, kind) in candidates {
        if lower.starts_with(prefix) && is_valid_suffix(kind, &ident[prefix.len()..]) {
            return Ok(kind);
        }
    }
    Err(format!("未知元件 '{ident}'（支持的元件原语：R, C, L, Q, W, Wo, Ws, Tlm, Tlms）"))
}

fn element_param_spec(id: &str, kind: ElementKind) -> (Vec<String>, Vec<f64>, Vec<f64>) {
    match kind {
        ElementKind::R => (vec![id.to_string()], vec![1e-9], vec![1e8]),
        ElementKind::C => (vec![id.to_string()], vec![1e-13], vec![1e2]),
        ElementKind::L => (vec![id.to_string()], vec![1e-12], vec![1e0]),
        ElementKind::Q => (vec![format!("{id}_T"), format!("{id}_P")], vec![1e-12, 0.2], vec![1e2, 1.0]),
        ElementKind::W => (vec![format!("{id}_sigma")], vec![1e-9], vec![1e7]),
        ElementKind::Wo => (vec![format!("{id}_R"), format!("{id}_T"), format!("{id}_P")], vec![1e-9, 1e-9, 0.2], vec![1e8, 1e6, 0.5]),
        ElementKind::Ws => (vec![format!("{id}_R"), format!("{id}_T"), format!("{id}_P")], vec![1e-9, 1e-9, 0.2], vec![1e8, 1e6, 1.0]),
        ElementKind::Tlm | ElementKind::Tlms => (vec![format!("{id}_Rion"), format!("{id}_Q"), format!("{id}_n")], vec![1e-9, 1e-12, 0.201], vec![1e8, 1e3, 1.0]),
        ElementKind::Tlmf | ElementKind::Tlmsf => (
            vec![format!("{id}_Rion"), format!("{id}_Rct"), format!("{id}_Q"), format!("{id}_n")],
            vec![1e-9, 1e-9, 1e-12, 0.201],
            vec![1e8, 1e8, 1e3, 1.0],
        ),
    }
}

struct Parser<'a> {
    tokens: &'a [Token],
    pos: usize,
    depth: usize,
    node_count: usize,
    elements: Vec<ElementDef>,
    param_names: Vec<String>,
    bounds_low: Vec<f64>,
    bounds_high: Vec<f64>,
}

impl<'a> Parser<'a> {
    fn bump_node(&mut self) -> Result<(), String> {
        self.node_count += 1;
        if self.node_count > MAX_AST_NODES {
            return Err(format!(
                "自定义电路语法树节点数超过上限（最多允许 {MAX_AST_NODES} 个节点）"
            ));
        }
        Ok(())
    }
    fn peek(&self) -> Option<&'a Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<&'a Token> {
        let tok = self.tokens.get(self.pos);
        if tok.is_some() {
            self.pos += 1;
        }
        tok
    }

    fn register_new_element(&mut self, id: &str) -> Result<usize, String> {
        if self.elements.iter().any(|e| e.id == id) {
            return Err(format!(
                "元件 ID '{id}' 重复出现（禁止隐式重名；如需显式共享参数请使用 @{id} 或 shared({id})）"
            ));
        }
        if self.elements.len() >= MAX_CUSTOM_ELEMENTS {
            return Err(format!(
                "自定义电路元件数量超过上限（最多允许 {MAX_CUSTOM_ELEMENTS} 个元件）"
            ));
        }
        let kind = classify_element_ident(id)?;
        let offset = self.param_names.len();
        let (names, lo, hi) = element_param_spec(id, kind);
        self.param_names.extend(names.iter().cloned());
        self.bounds_low.extend(lo);
        self.bounds_high.extend(hi);
        let idx = self.elements.len();
        self.elements.push(ElementDef {
            id: id.to_string(),
            kind,
            param_offset: offset,
            param_names: names,
        });
        Ok(idx)
    }

    fn resolve_shared_element(&self, id: &str) -> Result<usize, String> {
        self.elements
            .iter()
            .position(|e| e.id == id)
            .ok_or_else(|| format!("显式共享引用的元件 '{id}' 尚未在表达式前文定义"))
    }

    fn parse_series(&mut self) -> Result<CircuitNode, String> {
        if self.depth > MAX_AST_DEPTH {
            return Err(format!(
                "自定义电路括号嵌套深度超过上限（最多允许 {MAX_AST_DEPTH} 层）"
            ));
        }
        let first = self.parse_parallel()?;
        let mut items = vec![first];
        while matches!(self.peek(), Some(Token::Plus | Token::Minus)) {
            self.next();
            let rhs = self.parse_parallel()?;
            items.push(rhs);
        }
        if items.len() == 1 {
            Ok(items.pop().unwrap())
        } else {
            self.bump_node()?;
            Ok(CircuitNode::Series(items))
        }
    }

    fn parse_parallel(&mut self) -> Result<CircuitNode, String> {
        let first = self.parse_primary()?;
        let mut branches = vec![first];
        while matches!(self.peek(), Some(Token::PipePipe)) {
            self.next();
            let rhs = self.parse_primary()?;
            branches.push(rhs);
        }
        if branches.len() == 1 {
            Ok(branches.pop().unwrap())
        } else {
            self.bump_node()?;
            Ok(CircuitNode::Parallel(branches))
        }
    }

    fn parse_primary(&mut self) -> Result<CircuitNode, String> {
        match self.next() {
            None => Err("自定义电路语法错误：运算符或括号后缺少元件表达式。".to_string()),
            Some(Token::LParen) => {
                if matches!(self.peek(), Some(Token::RParen)) {
                    return Err("自定义电路语法错误：空括号 '()' 无效。".to_string());
                }
                self.depth += 1;
                if self.depth > MAX_AST_DEPTH {
                    return Err(format!(
                        "自定义电路括号嵌套深度超过上限（最多允许 {MAX_AST_DEPTH} 层）"
                    ));
                }
                let inner = self.parse_series()?;
                self.depth -= 1;
                match self.next() {
                    Some(Token::RParen) => Ok(inner),
                    _ => Err("括号不匹配：缺少闭合右括号 ')'。".to_string()),
                }
            }
            Some(Token::At) => match self.next() {
                Some(Token::Ident(id)) => {
                    self.bump_node()?;
                    Ok(CircuitNode::Element(self.resolve_shared_element(id)?))
                }
                _ => Err("语法错误：'@' 后必须紧跟已定义的元件名称。".to_string()),
            },
            Some(Token::Ident(name)) if name.eq_ignore_ascii_case("parallel") => {
                if !matches!(self.next(), Some(Token::LParen)) {
                    return Err("语法错误：'parallel' 后必须紧跟 '('。".to_string());
                }
                if matches!(self.peek(), Some(Token::RParen)) {
                    return Err("语法错误：parallel() 内部不能为空，至少需要 2 条支路。".to_string());
                }
                self.depth += 1;
                if self.depth > MAX_AST_DEPTH {
                    return Err(format!(
                        "自定义电路括号嵌套深度超过上限（最多允许 {MAX_AST_DEPTH} 层）"
                    ));
                }
                let mut branches = vec![self.parse_series()?];
                while matches!(self.peek(), Some(Token::Comma)) {
                    self.next();
                    branches.push(self.parse_series()?);
                }
                self.depth -= 1;
                if !matches!(self.next(), Some(Token::RParen)) {
                    return Err("括号不匹配：parallel(...) 缺少闭合右括号 ')'。".to_string());
                }
                if branches.len() < 2 {
                    return Err("语法错误：parallel(...) 至少需要 2 条逗号分隔的并联支路。".to_string());
                }
                self.bump_node()?;
                Ok(CircuitNode::Parallel(branches))
            }
            Some(Token::Ident(name)) if name.eq_ignore_ascii_case("shared") => {
                if !matches!(self.next(), Some(Token::LParen)) {
                    return Err("语法错误：'shared' 后必须紧跟 '('。".to_string());
                }
                let id = match self.next() {
                    Some(Token::Ident(s)) => s,
                    _ => return Err("语法错误：shared(...) 内必须指定元件 ID。".to_string()),
                };
                if !matches!(self.next(), Some(Token::RParen)) {
                    return Err("括号不匹配：shared(...) 缺少闭合右括号 ')'。".to_string());
                }
                self.bump_node()?;
                Ok(CircuitNode::Element(self.resolve_shared_element(id)?))
            }
            Some(Token::Ident(name)) => {
                self.bump_node()?;
                let idx = self.register_new_element(name)?;
                Ok(CircuitNode::Element(idx))
            }
            Some(Token::RParen) => Err("括号不匹配：遇到了多余的右括号 ')'。".to_string()),
            Some(tok) => Err(format!("自定义电路语法错误：意外的语法符号 {tok:?}")),
        }
    }
}

fn flatten_circuit_node(node: CircuitNode) -> CircuitNode {
    match node {
        CircuitNode::Element(idx) => CircuitNode::Element(idx),
        CircuitNode::Series(items) => {
            let mut flat = Vec::with_capacity(items.len());
            for item in items {
                match flatten_circuit_node(item) {
                    CircuitNode::Series(nested) => flat.extend(nested),
                    other => flat.push(other),
                }
            }
            if flat.len() == 1 {
                flat.pop().unwrap()
            } else {
                CircuitNode::Series(flat)
            }
        }
        CircuitNode::Parallel(branches) => {
            let mut flat = Vec::with_capacity(branches.len());
            for br in branches {
                match flatten_circuit_node(br) {
                    CircuitNode::Parallel(nested) => flat.extend(nested),
                    other => flat.push(other),
                }
            }
            if flat.len() == 1 {
                flat.pop().unwrap()
            } else {
                CircuitNode::Parallel(flat)
            }
        }
    }
}

impl CompiledCircuit {
    /// Check whether `model_key` denotes a custom circuit expression (`"custom:..."`).
    pub fn is_custom_key(model_key: &str) -> bool {
        model_key.starts_with("custom:") || model_key.starts_with("CUSTOM:")
    }

    /// Parse a `"custom:<expr>"` model key (or bare `<expr>`) into a compiled AST once.
    pub fn parse(model_key_or_expr: &str) -> Result<Self, String> {
        let raw = model_key_or_expr
            .strip_prefix("custom:")
            .or_else(|| model_key_or_expr.strip_prefix("CUSTOM:"))
            .unwrap_or(model_key_or_expr)
            .trim();
        if raw.is_empty() {
            return Err("自定义等效电路表达式不能为空。".to_string());
        }
        let tokens = tokenize(raw)?;
        if tokens.is_empty() {
            return Err("自定义等效电路表达式不能为空。".to_string());
        }
        let mut parser = Parser {
            tokens: &tokens,
            pos: 0,
            depth: 0,
            node_count: 0,
            elements: Vec::new(),
            param_names: Vec::new(),
            bounds_low: Vec::new(),
            bounds_high: Vec::new(),
        };
        let root = flatten_circuit_node(parser.parse_series()?);
        if let Some(rem) = parser.peek() {
            return match rem {
                Token::RParen => Err("括号不匹配：存在多余的右括号 ')'。".to_string()),
                Token::Ident(id) => Err(format!(
                    "语法错误：元件 '{id}' 前缺少串并联运算符（'+'、'-' 或 '||'）。"
                )),
                Token::LParen => {
                    Err("语法错误：括号前缺少串并联运算符（'+'、'-' 或 '||'）。".to_string())
                }
                _ => Err(format!("自定义电路语法错误：尾部存在多余符号 {rem:?}")),
            };
        }
        if parser.elements.is_empty() {
            return Err("自定义等效电路未包含任何有效电化学元件。".to_string());
        }
        Ok(Self {
            raw_expr: raw.to_string(),
            root,
            elements: parser.elements,
            param_names: parser.param_names,
            bounds_low: parser.bounds_low,
            bounds_high: parser.bounds_high,
        })
    }

    /// Human-readable label for fit outcomes.
    pub fn display_label(&self) -> String {
        format!("Custom [{}]", self.raw_expr)
    }

    /// Whether any element in the circuit is an inductor `L` (preserving `Z'' > 0` points).
    pub fn has_inductor(&self) -> bool {
        self.elements.iter().any(|e| e.kind == ElementKind::L)
    }

    fn eval_element(&self, idx: usize, omega: f64, params: &[f64]) -> Complex64 {
        let el = &self.elements[idx];
        let o = el.param_offset;
        let w = omega.max(1e-30);
        match el.kind {
            ElementKind::R => Complex64::new(params[o], 0.0),
            ElementKind::C => Complex64::new(0.0, -1.0 / (w * params[o].max(1e-30))),
            ElementKind::L => Complex64::new(0.0, w * params[o]),
            ElementKind::Q => z_cpe(w, params[o], params[o + 1]),
            ElementKind::W => {
                let s = params[o] / w.sqrt();
                Complex64::new(s, -s)
            }
            ElementKind::Wo => z_warburg_open(w, params[o], params[o + 1], params[o + 2]),
            ElementKind::Ws => z_warburg_short(w, params[o], params[o + 1], params[o + 2]),
            ElementKind::Tlm => z_tlm_open(w, params[o], params[o + 1] * jw_pow(w, params[o + 2])),
            ElementKind::Tlms => z_tlm_short(w, params[o], params[o + 1] * jw_pow(w, params[o + 2])),
            ElementKind::Tlmf => {
                let y_wall = Complex64::new(1.0 / params[o + 1].max(1e-30), 0.0)
                    + params[o + 2] * jw_pow(w, params[o + 3]);
                z_tlm_open(w, params[o], y_wall)
            }
            ElementKind::Tlmsf => {
                let y_wall = Complex64::new(1.0 / params[o + 1].max(1e-30), 0.0)
                    + params[o + 2] * jw_pow(w, params[o + 3]);
                z_tlm_short(w, params[o], y_wall)
            }
        }
    }

    fn eval_node(&self, node: &CircuitNode, omega: f64, params: &[f64]) -> Complex64 {
        match node {
            CircuitNode::Element(idx) => self.eval_element(*idx, omega, params),
            CircuitNode::Series(items) => {
                let mut sum = Complex64::new(0.0, 0.0);
                for child in items {
                    sum += self.eval_node(child, omega, params);
                }
                sum
            }
            CircuitNode::Parallel(branches) => {
                let mut y_sum = Complex64::new(0.0, 0.0);
                for child in branches {
                    let zb = self.eval_node(child, omega, params);
                    let norm = zb.norm();
                    if norm < 1e-30 {
                        return Complex64::new(0.0, 0.0);
                    }
                    if zb.re.is_finite() && zb.im.is_finite() && norm < 1e30 {
                        y_sum += Complex64::new(1.0, 0.0) / zb;
                    }
                }
                if y_sum.norm() < 1e-30 {
                    Complex64::new(1e30, 0.0)
                } else {
                    Complex64::new(1.0, 0.0) / y_sum
                }
            }
        }
    }

    /// Evaluate complex impedance across `freq_hz` without re-parsing any expression string.
    pub fn evaluate(&self, freq_hz: &[f64], params: &[f64]) -> Vec<Complex64> {
        freq_hz
            .iter()
            .map(|&f| self.eval_node(&self.root, 2.0 * PI * f.max(1e-30), params))
            .collect()
    }

    /// Generate physics-informed multi-start initial parameter vectors for CNLS fitting.
    pub fn generate_seeds(
        &self,
        spectrum: &SpectrumData,
        manual_splits: Option<&[usize]>,
    ) -> Vec<Vec<f64>> {
        let n = spectrum.n_points();
        let n_par = self.param_names.len();
        if n == 0 || n_par == 0 {
            return vec![vec![1.0; n_par]];
        }
        let zr = &spectrum.z_real_ohm;
        let zi = &spectrum.z_imag_ohm;
        let freq = &spectrum.freq_hz;

        let rs_est = zr.iter().copied().fold(f64::INFINITY, f64::min).max(1e-5);
        let zr_max = zr.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let span = (zr_max - rs_est).max(rs_est * 0.5).max(1e-2);
        let f_hi = freq.iter().copied().fold(0.0f64, f64::max).max(1.0);
        let f_lo = freq.iter().copied().fold(f64::INFINITY, f64::min).max(1e-4);

        let mut idx_lo = 0usize;
        let mut idx_pk = n / 2;
        let mut max_neg_im = f64::NEG_INFINITY;
        for i in 0..n {
            if freq[i] < freq[idx_lo] {
                idx_lo = i;
            }
            if -zi[i] > max_neg_im {
                max_neg_im = -zi[i];
                idx_pk = i;
            }
        }
        let f_pk = freq[idx_pk].max(1e-4);
        let im_lo_abs = zi[idx_lo].abs().max(0.1);

        let mut l_est = 1e-7f64;
        for i in 0..n.min(12) {
            if freq[i] > 0.0 && zi[i] > 0.0 {
                let cand = zi[i] / (2.0 * PI * freq[i]);
                if cand.is_finite() && cand > 0.0 {
                    l_est = cand.clamp(1e-11, 1e-1);
                    break;
                }
            }
        }

        // Assign each element to an optional parallel-group ordinal (0..n_arcs).
        let mut elem_arc: Vec<Option<usize>> = vec![None; self.elements.len()];
        let mut n_arcs = 0usize;
        fn walk_arcs(node: &CircuitNode, cur_arc: Option<usize>, n_arcs: &mut usize, out: &mut [Option<usize>]) {
            match node {
                CircuitNode::Element(idx) => {
                    if out[*idx].is_none() {
                        out[*idx] = cur_arc;
                    }
                }
                CircuitNode::Series(items) => {
                    for it in items {
                        walk_arcs(it, cur_arc, n_arcs, out);
                    }
                }
                CircuitNode::Parallel(branches) => {
                    let my_arc = cur_arc.unwrap_or_else(|| {
                        let id = *n_arcs;
                        *n_arcs += 1;
                        id
                    });
                    for br in branches {
                        walk_arcs(br, Some(my_arc), n_arcs, out);
                    }
                }
            }
        }
        walk_arcs(&self.root, None, &mut n_arcs, &mut elem_arc);

        let has_diffusive = self.elements.iter().any(|e| {
            matches!(
                e.kind,
                ElementKind::W | ElementKind::Wo | ElementKind::Ws | ElementKind::Tlm | ElementKind::Tlms
            )
        });
        let arc_share = span / ((n_arcs.max(1) + usize::from(has_diffusive)) as f64);

        // Characteristic frequencies and resistances per parallel arc
        let mut arc_f = vec![f_pk; n_arcs.max(1)];
        let mut arc_r = vec![arc_share.max(1e-3); n_arcs.max(1)];
        let arc_n = vec![0.88f64; n_arcs.max(1)];
        let mut split_tail_f = (f_lo * 5.0).max(1e-3);
        let mut split_tail_r = (span * 0.2).max(1e-4);

        if n_arcs == 1 {
            let ms1 = manual_splits.and_then(|s| s.first().copied());
            let seg = detect_segments(spectrum, "single", ms1, None, None, None);
            let pk = seg.peak_indices.first().copied().unwrap_or(idx_pk).min(n - 1);
            let sp = seg.split_indices.first().copied().unwrap_or((2 * n / 3).min(n - 1)).min(n - 1);
            arc_f[0] = freq[pk].max(1e-4);
            arc_r[0] = (zr[sp] - rs_est).max(span * 0.5).max(1e-4);
            split_tail_f = freq[sp].max(1e-5);
            split_tail_r = (zr[n - 1] - zr[sp]).max(1e-4);
        } else if n_arcs >= 2 {
            let log_hi = (f_hi * 0.25).max(f_lo * 2.0).log10();
            let log_lo = (f_lo * 4.0).min(f_hi * 0.25).log10();
            for k in 0..n_arcs {
                let frac = (k as f64 + 0.5) / (n_arcs as f64);
                arc_f[k] = 10f64.powf(log_hi + (log_lo - log_hi) * frac).max(1e-4);
            }
            if n_arcs == 2 {
                let ms1 = manual_splits.and_then(|s| s.first().copied());
                let ms2 = manual_splits.and_then(|s| s.get(1).copied());
                let seg = detect_segments(spectrum, "double", ms1, ms2, None, None);
                let p1 = seg.peak_indices.first().copied().unwrap_or(n / 4).min(n - 1);
                let p2 = seg.peak_indices.get(1).copied().unwrap_or(3 * n / 4).min(n - 1);
                let s1 = seg.split_indices.first().copied().unwrap_or(n / 2).min(n - 1);
                let s2 = seg.split_indices.get(1).copied().unwrap_or(3 * n / 4).min(n - 1);
                arc_f[0] = freq[p1].max(1e-4);
                arc_f[1] = freq[p2].max(1e-4);
                arc_r[0] = (zr[s1] - rs_est).max(1e-4);
                arc_r[1] = (zr[s2] - zr[s1]).max(1e-4);
                split_tail_f = freq[s2].max(1e-5);
                split_tail_r = (zr[n - 1] - zr[s2]).max(1e-4);
            }
        }

        let build_vec = |f_vec: &[f64], r_vec: &[f64], n_vec: &[f64], w_scale: f64, use_cap_wo: bool| -> Vec<f64> {
            let mut p = vec![0.0f64; n_par];
            let mut seen_top_r = false;
            for (ei, el) in self.elements.iter().enumerate() {
                let o = el.param_offset;
                let a_idx = elem_arc[ei];
                let fc = a_idx.map(|k| f_vec[k]).unwrap_or(f_lo).max(1e-5);
                let rc = a_idx.map(|k| r_vec[k]).unwrap_or(span * 0.4).max(1e-5);
                let nc = a_idx.map(|k| n_vec[k]).unwrap_or(0.88).clamp(0.4, 1.0);
                let wc = 2.0 * PI * fc;
                match el.kind {
                    ElementKind::R => {
                        p[o] = if a_idx.is_some() {
                            rc
                        } else if !seen_top_r {
                            seen_top_r = true;
                            rs_est
                        } else {
                            (span * 0.1).max(1e-4)
                        };
                    }
                    ElementKind::C => {
                        p[o] = if a_idx.is_some() { 1.0 / (rc * wc) } else { 1.0 / (im_lo_abs * 2.0 * PI * f_lo) };
                    }
                    ElementKind::L => p[o] = l_est,
                    ElementKind::Q => {
                        p[o] = if a_idx.is_some() {
                            1.0 / (rc * wc.powf(nc))
                        } else {
                            1.0 / (im_lo_abs * (2.0 * PI * f_lo).powf(nc))
                        };
                        p[o + 1] = nc;
                    }
                    ElementKind::W => {
                        p[o] = (span * 0.25 * w_scale).max(1e-4) * (2.0 * PI * f_lo).sqrt();
                    }
                    ElementKind::Wo => {
                        let r_tail = (split_tail_r * w_scale).max(1e-4);
                        p[o] = r_tail;
                        p[o + 1] = if use_cap_wo {
                            (r_tail / (2.0 * PI * f_lo * im_lo_abs)).max(1e-6)
                        } else {
                            (1.0 / (2.0 * PI * split_tail_f)).max(1e-6)
                        };
                        p[o + 2] = 0.5;
                    }
                    ElementKind::Ws => {
                        p[o] = (split_tail_r * w_scale).max(1e-4);
                        p[o + 1] = (1.0 / (2.0 * PI * split_tail_f)).max(1e-6);
                        p[o + 2] = 0.5;
                    }
                    ElementKind::Tlm | ElementKind::Tlms => {
                        p[o] = (span * 1.8 * w_scale).max(1e-3);
                        p[o + 1] = 1.0 / (im_lo_abs * (2.0 * PI * f_lo).powf(0.9));
                        p[o + 2] = 0.9;
                    }
                    ElementKind::Tlmf | ElementKind::Tlmsf => {
                        p[o] = (span * 0.5 * w_scale).max(1e-3);
                        p[o + 1] = (span * 0.7).max(1e-3);
                        p[o + 2] = 1.0 / ((span * 0.7).max(1e-3) * (2.0 * PI * f_pk).powf(0.9));
                        p[o + 3] = 0.9;
                    }
                }
            }
            for j in 0..n_par {
                p[j] = p[j].clamp(self.bounds_low[j], self.bounds_high[j]);
            }
            p
        };

        let mut seeds = Vec::with_capacity(6);
        seeds.push(build_vec(&arc_f, &arc_r, &arc_n, 1.0, false));
        seeds.push(build_vec(&arc_f, &arc_r, &arc_n, 1.0, true));

        // DRT-guided seed for multi-arc topologies
        if n_arcs >= 2 && n >= 10 {
            if let Ok(drt) = crate::native_drt::compute_native_drt(spectrum, Some(1e-4), 15, false) {
                if drt.peaks.len() >= 2 {
                    let mut pks = drt.peaks;
                    pks.sort_by(|a, b| a.tau_s.total_cmp(&b.tau_s));
                    let mut df = arc_f.clone();
                    let mut dr = arc_r.clone();
                    let mut dn = arc_n.clone();
                    for k in 0..n_arcs.min(pks.len()) {
                        df[k] = pks[k].characteristic_freq_hz.max(1e-5);
                        dr[k] = pks[k].area_r_ohm.max(1e-3);
                        dn[k] = pks[k].cpe_n_est.clamp(0.5, 1.0);
                    }
                    seeds.push(build_vec(&df, &dr, &dn, 1.0, false));
                }
            }
        }

        let f_fast: Vec<f64> = arc_f.iter().map(|&f| f * 2.2).collect();
        let r_skew1: Vec<f64> = arc_r
            .iter()
            .enumerate()
            .map(|(k, &r)| if k % 2 == 0 { r * 0.65 } else { r * 1.35 })
            .collect();
        seeds.push(build_vec(&f_fast, &r_skew1, &arc_n, 1.2, false));

        let f_slow: Vec<f64> = arc_f.iter().map(|&f| (f * 0.45).max(1e-5)).collect();
        let r_skew2: Vec<f64> = arc_r
            .iter()
            .enumerate()
            .map(|(k, &r)| if k % 2 == 0 { r * 1.4 } else { r * 0.7 })
            .collect();
        seeds.push(build_vec(&f_slow, &r_skew2, &vec![0.95; n_arcs.max(1)], 0.7, true));

        seeds
    }

    /// Compute Hsu-Mansfeld (`c_eff_*`) and optional Brug (`c_brug_*`, ONLY when a valid positive
    /// series ohmic resistance `Rs > 0` exists in the circuit) metrics for `R || Q` branches.
    pub fn effective_capacitance_metrics(
        &self,
        params: &HashMap<String, f64>,
    ) -> HashMap<String, f64> {
        let mut out = HashMap::new();

        // Sum top-level series pure resistors as electrolyte ohmic resistance `Rs`.
        let mut top_r_sum = 0.0f64;
        let mut has_top_r = false;
        let collect_top_r = |el_idx: usize, sum: &mut f64, found: &mut bool| {
            let el = &self.elements[el_idx];
            if el.kind == ElementKind::R {
                if let Some(&v) = params.get(&el.param_names[0]) {
                    if v.is_finite() && v > 0.0 {
                        *sum += v;
                        *found = true;
                    }
                }
            }
        };
        match &self.root {
            CircuitNode::Element(idx) => collect_top_r(*idx, &mut top_r_sum, &mut has_top_r),
            CircuitNode::Series(items) => {
                for it in items {
                    if let CircuitNode::Element(idx) = it {
                        collect_top_r(*idx, &mut top_r_sum, &mut has_top_r);
                    }
                }
            }
            CircuitNode::Parallel(_) => {}
        }
        let base_rs = if has_top_r && top_r_sum > 0.0 {
            Some(top_r_sum)
        } else {
            None
        };

        // Extract (r_eq, q_t, q_p) pairs from Parallel nodes containing one Q:
        // 1) Finite-DC resistive / transmissive-Warburg (`Ws`) networks use exact DC resistance (`Z_Ws(0) = Ws_R`).
        // 2) Standard 2-branch blocking-diffusion Randles motif `Q || (R_ct + W/Wo)` uses `R_ct` (matching built-in ZView Randles).
        let mut pairs: Vec<(f64, f64, f64)> = Vec::new();
        fn pure_dc_resistance(
            br: &CircuitNode,
            elements: &[ElementDef],
            params: &HashMap<String, f64>,
        ) -> Result<f64, ()> {
            match br {
                CircuitNode::Element(idx) => match elements[*idx].kind {
                    ElementKind::R | ElementKind::Ws => {
                        let r = params.get(&elements[*idx].param_names[0]).copied().unwrap_or(0.0);
                        if r.is_finite() && r > 0.0 { Ok(r) } else { Err(()) }
                    }
                    _ => Err(()),
                },
                CircuitNode::Series(ch) => {
                    let mut r_sum = 0.0;
                    for c in ch {
                        r_sum += pure_dc_resistance(c, elements, params)?;
                    }
                    if r_sum.is_finite() && r_sum > 0.0 { Ok(r_sum) } else { Err(()) }
                }
                CircuitNode::Parallel(sub_br) => {
                    let mut g_sum = 0.0;
                    for b in sub_br {
                        let r_sub = pure_dc_resistance(b, elements, params)?;
                        g_sum += 1.0 / r_sub;
                    }
                    if g_sum.is_finite() && g_sum > 0.0 { Ok(1.0 / g_sum) } else { Err(()) }
                }
            }
        }
        let randles_blocking_ct_resistance = |br: &CircuitNode| -> Option<f64> {
            let CircuitNode::Series(ch) = br else { return None; };
            let mut r_sum = 0.0;
            let mut has_r = false;
            let mut blocking_diff_count = 0usize;
            for c in ch {
                match c {
                    CircuitNode::Element(idx)
                        if matches!(self.elements[*idx].kind, ElementKind::W | ElementKind::Wo) =>
                    {
                        blocking_diff_count += 1;
                    }
                    other => {
                        let r = pure_dc_resistance(other, &self.elements, params).ok()?;
                        r_sum += r;
                        has_r = true;
                    }
                }
            }
            (has_r && blocking_diff_count == 1 && r_sum > 0.0 && r_sum.is_finite()).then_some(r_sum)
        };

        let mut visit_parallels = |branches: &[CircuitNode]| {
            let mut q_els = Vec::new();
            let mut non_q = Vec::new();
            for b in branches {
                match b {
                    CircuitNode::Element(idx) if self.elements[*idx].kind == ElementKind::Q => {
                        q_els.push(&self.elements[*idx]);
                    }
                    other => non_q.push(other),
                }
            }
            if q_els.len() != 1 || non_q.is_empty() {
                return;
            }
            let r_eq_opt = {
                let mut g_sum = 0.0;
                let mut all_dc = true;
                for b in &non_q {
                    match pure_dc_resistance(b, &self.elements, params) {
                        Ok(r) => g_sum += 1.0 / r,
                        Err(()) => {
                            all_dc = false;
                            break;
                        }
                    }
                }
                if all_dc && g_sum > 0.0 && g_sum.is_finite() {
                    Some(1.0 / g_sum)
                } else if non_q.len() == 1 {
                    randles_blocking_ct_resistance(non_q[0])
                } else {
                    None
                }
            };
            if let Some(r_eq) = r_eq_opt {
                let qe = q_els[0];
                if let (Some(&qt), Some(&qp)) = (
                    params.get(&qe.param_names[0]),
                    params.get(&qe.param_names[1]),
                ) {
                    pairs.push((r_eq, qt, qp));
                }
            }
        };

        match &self.root {
            CircuitNode::Parallel(br) => visit_parallels(br),
            CircuitNode::Series(items) => {
                for it in items {
                    if let CircuitNode::Parallel(br) = it {
                        visit_parallels(br);
                    }
                }
            }
            CircuitNode::Element(_) => {}
        }

        let eval_pair = |rs_opt: Option<f64>, r: f64, q: f64, n: f64| -> Option<(f64, Option<f64>, f64, f64)> {
            if !(r.is_finite() && r > 0.0 && q.is_finite() && q > 0.0 && n.is_finite() && n > 0.1) {
                return None;
            }
            let inv_n = 1.0 / n;
            let c_hm = (q * r.powf(1.0 - n)).powf(inv_n);
            let tau = r * c_hm;
            let fc = 1.0 / (2.0 * PI * tau.max(1e-30));
            let c_brug = rs_opt.and_then(|rs| {
                if rs.is_finite() && rs > 0.0 {
                    let cb = q.powf(inv_n) * (1.0 / rs + 1.0 / r).powf((n - 1.0) * inv_n);
                    cb.is_finite().then_some(cb)
                } else {
                    None
                }
            });
            (c_hm.is_finite() && tau.is_finite()).then_some((c_hm, c_brug, tau, fc))
        };

        if pairs.len() == 1 {
            let (r, q, n) = pairs[0];
            if let Some((c_hm, c_brug, tau, fc)) = eval_pair(base_rs, r, q, n) {
                out.insert("c_eff_f".to_string(), c_hm);
                if let Some(cb) = c_brug {
                    out.insert("c_brug_f".to_string(), cb);
                }
                out.insert("tau_eff_s".to_string(), tau);
                out.insert("fc_hz".to_string(), fc);
            }
        } else if pairs.len() >= 2 {
            let mut r_acc = base_rs;
            for (idx, &(r, q, n)) in pairs.iter().enumerate() {
                if let Some((c_hm, c_brug, tau, fc)) = eval_pair(r_acc, r, q, n) {
                    let tag = match (pairs.len(), idx) {
                        (2, 0) => "sei".to_string(),
                        (2, 1) => "ct".to_string(),
                        _ => format!("{}", idx + 1),
                    };
                    out.insert(format!("c_eff_{tag}_f"), c_hm);
                    if let Some(cb) = c_brug {
                        out.insert(format!("c_brug_{tag}_f"), cb);
                    }
                    out.insert(format!("tau_{tag}_s"), tau);
                    out.insert(format!("fc_{tag}_hz"), fc);
                }
                r_acc = r_acc.map(|rs| rs + r);
            }
        }

        out
    }
}
