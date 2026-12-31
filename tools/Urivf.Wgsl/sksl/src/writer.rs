// SPDX-License-Identifier: BSD-3-Clause
use super::{Coordinates, Error, Result, Skia, fail, function};
use naga::{
    AddressSpace, BinaryOperator as B, Block, Expression as E, Function, Handle, Literal,
    MathFunction as M, Module, RelationalFunction as R, ResourceBinding, Scalar, Span,
    Statement as S, TypeInner as T, UnaryOperator, VectorSize,
    valid::{FunctionInfo, ModuleInfo},
};
use serde_json::{Value, json};
use std::collections::BTreeSet;

type Expr = Handle<E>;
type Func = Handle<Function>;

fn type_name(ty: &T, at: Span) -> Result<String> {
    let name = match ty {
        T::Scalar(scalar) | T::Vector { scalar, .. } => match *scalar {
            Scalar::F32 => "float",
            Scalar::I32 => "int",
            Scalar::BOOL => "bool",
            _ => return fail(at, format!("Unsupported SkSL scalar {scalar:?}")),
        },
        T::Matrix {
            columns,
            rows,
            scalar: Scalar::F32,
        } => return Ok(format!("float{}x{}", *columns as u8, *rows as u8)),
        _ => return fail(at, format!("Unsupported SkSL type {ty:?}")),
    };
    Ok(if let T::Vector { size, .. } = ty {
        format!("{name}{}", *size as u8)
    } else {
        name.into()
    })
}

fn check_point_function(m: &Module, h: Func) -> Result<()> {
    let f = &m.functions[h];
    let vector = |size| T::Vector {
        size,
        scalar: Scalar::F32,
    };
    if f.arguments.len() != 1
        || m.types[f.arguments[0].ty].inner != vector(VectorSize::Bi)
        || !f
            .result
            .as_ref()
            .is_some_and(|r| m.types[r.ty].inner == vector(VectorSize::Quad))
    {
        return fail(
            m.functions.get_span(h),
            format!(
                "Expected fn {}(point: vec2f) -> vec4f",
                f.name.as_deref().unwrap_or_default()
            ),
        );
    }
    Ok(())
}

fn binding(group: u32, binding: u32) -> Option<ResourceBinding> {
    Some(ResourceBinding { group, binding })
}

// A child may return transparent decal outside the image. Keep color math in
// the caller: replacing a tinted or multi-tap sample with eval would lose it.
fn check_sample_returns(f: &Function, block: &Block) -> Result<usize> {
    let mut samples = 0;
    for (stmt, &at) in block.span_iter() {
        match stmt {
            S::Block(b) => samples += check_sample_returns(f, b)?,
            S::If { accept, reject, .. } => {
                samples += check_sample_returns(f, accept)?;
                samples += check_sample_returns(f, reject)?;
            }
            S::Return { value: Some(e) } => match f.expressions[*e] {
                E::ImageSample {
                    level,
                    gather: None,
                    offset: None,
                    ..
                } if matches!(level, naga::SampleLevel::Auto | naga::SampleLevel::Zero)
                    || matches!(level, naga::SampleLevel::Exact(l) if matches!(f.expressions[l],E::Literal(Literal::F32(0.0)))) =>
                {
                    samples += 1;
                }
                E::ZeroValue(_) => {}
                E::Splat { value, .. }
                    if matches!(f.expressions[value], E::Literal(Literal::F32(0.0))) => {}
                _ => {
                    return fail(
                        at,
                        "A child adapter must return an unmodified level-zero sample or transparent decal",
                    );
                }
            },
            S::Emit(_) | S::Store { .. } | S::Call { .. } => {}
            _ => return fail(at, "Unsupported control flow in child adapter"),
        }
    }
    Ok(samples)
}

// A child adapter owns the image's coordinate transform and boundary test on
// GPU. Skia supplies that mapping itself via the shader bound to this slot.
// Only the adapter call is replaced, never an arbitrary texture expression.
fn child_adapters(m: &Module, info: &ModuleInfo, config: &Skia) -> Result<Vec<Func>> {
    let mut adapters = Vec::new();
    let mut bindings = BTreeSet::new();
    for child in &config.children {
        let h = function(m, &child.sample)?;
        check_point_function(m, h)?;
        let at = m.functions.get_span(h);
        let invalid = || {
            Error(
                at,
                format!(
                    "Expected child '{}' in {} to sample its own bound texture_2d<f32> with sampler 0/1",
                    child.name, child.sample
                ),
            )
        };
        let samples = &info[h].sampling_set;
        let key = samples.iter().next().ok_or_else(invalid)?;
        let image = &m.global_variables[key.image];
        if check_sample_returns(&m.functions[h], &m.functions[h].body)? != 1
            || samples.len() != 1
            || image.name.as_ref() != Some(&child.name)
            || !matches!(
                image.binding,
                Some(ResourceBinding {
                    group: 0,
                    binding: 0 | 3
                })
            )
            || m.global_variables[key.sampler].binding != binding(0, 1)
            || !matches!(
                m.types[image.ty].inner,
                T::Image {
                    dim: naga::ImageDimension::D2,
                    arrayed: false,
                    class: naga::ImageClass::Sampled {
                        kind: naga::ScalarKind::Float,
                        multi: false
                    }
                }
            )
            || !bindings.insert(image.binding)
            || m.global_variables.iter().any(|(g, v)| {
                !info[h][g].is_empty()
                    && g != key.image
                    && g != key.sampler
                    && v.binding != binding(0, 2)
            })
        {
            return Err(invalid());
        }
        adapters.push(h);
    }
    Ok(adapters)
}

fn called(block: &Block, out: &mut BTreeSet<Func>) {
    for stmt in block.iter() {
        match stmt {
            S::Call { function, .. } => {
                out.insert(*function);
            }
            S::Block(b) => called(b, out),
            S::If { accept, reject, .. } => {
                called(accept, out);
                called(reject, out);
            }
            S::Loop {
                body, continuing, ..
            } => {
                called(body, out);
                called(continuing, out);
            }
            S::Switch { cases, .. } => {
                for case in cases {
                    called(&case.body, out)
                }
            }
            _ => {}
        }
    }
}

// Naga keeps callees before callers. Traverse backwards once to find the
// closure, then write definitions in dependency order, stopping at adapters.
fn reachable(m: &Module, f: &Function, stop: &[Func]) -> BTreeSet<Func> {
    let mut used = BTreeSet::new();
    called(&f.body, &mut used);
    for (h, f) in m.functions.iter().rev() {
        if used.contains(&h) && !stop.contains(&h) {
            called(&f.body, &mut used);
        }
    }
    used
}

// One effect has one kernel. The pass and Skia may enter it with arguments of
// their own, such as how far a boundary test forgives interpolated coordinates.
fn shares_kernel(
    m: &Module,
    fragment: &Function,
    root: Func,
    used: &BTreeSet<Func>,
    adapters: &[Func],
) -> bool {
    let pass = reachable(m, fragment, &[]);
    pass.contains(&root)
        || used
            .iter()
            .filter(|h| pass.contains(h) && !adapters.contains(h))
            .any(|&h| {
                let calls = reachable(m, &m.functions[h], adapters);
                adapters.iter().all(|a| calls.contains(a))
            })
}

pub(super) fn generate(
    m: &Module,
    info: &ModuleInfo,
    config: Skia,
    fragment: Option<&Function>,
) -> Result<Value> {
    let root = function(m, &config.entry_point)?;
    let at = m.functions.get_span(root);
    check_point_function(m, root)?;
    if matches!(config.coordinates, Coordinates::Mesh)
        && (!config.children.is_empty() || fragment.is_some())
    {
        return fail(at, "Mesh coordinates require a childless Skia-only effect");
    }
    let adapters = child_adapters(m, info, &config)?;
    let mut used = reachable(m, &m.functions[root], &adapters);
    if let Some(f) = fragment
        && !shares_kernel(m, f, root, &used, &adapters)
    {
        return fail(
            at,
            "The WGSL fragment must call the selected local Skia function, or one it calls that reads every child",
        );
    }
    let mut source = String::new();
    let mut children = Vec::new();
    for (i, h) in adapters.iter().enumerate() {
        if !used.remove(h) {
            return fail(
                at,
                format!("Unreferenced child {}", config.children[i].name),
            );
        }
        children.push(&config.children[i].name);
        source.push_str(&format!("uniform shader c{i};\n"));
    }
    used.insert(root);
    let mut uniforms = Vec::new();
    let mut count = 0;
    let mut wgsl_size = 0;
    for (g, v) in m.global_variables.iter() {
        if !used.iter().any(|h| {
            m.functions[*h]
                .expressions
                .iter()
                .any(|(_, e)| matches!(e,E::GlobalVariable(id) if *id==g))
        }) {
            continue;
        }
        let loc = m.global_variables.get_span(g);
        if v.binding != binding(1, 0) || v.space != AddressSpace::Uniform || !uniforms.is_empty() {
            return fail(
                loc,
                format!(
                    "Unexpected resource '{}': use a child adapter or a uniform block at 1/0",
                    v.name.as_deref().unwrap_or_default()
                ),
            );
        }
        let T::Struct { members, span } = &m.types[v.ty].inner else {
            return fail(loc, "Expected a parameter struct at 1/0");
        };
        wgsl_size = *span;
        for (i, member) in members.iter().enumerate() {
            let ty = &m.types[member.ty].inner;
            let n = match *ty {
                T::Scalar(Scalar::F32) => 1,
                T::Vector {
                    size,
                    scalar: Scalar::F32,
                } => size as u32,
                T::Matrix {
                    columns,
                    rows,
                    scalar: Scalar::F32,
                } => columns as u32 * rows as u32,
                _ => {
                    return fail(
                        loc,
                        "Skia parameters must be f32 scalars, vectors or matrices",
                    );
                }
            };
            let kind = type_name(ty, loc)?;
            let name = format!("u{i}");
            source.push_str(&format!("uniform {kind} {name};\n"));
            uniforms.push(json!({"name":name, "sourceName":member.name,"type":kind,
                "wgslOffset":member.offset,"floatOffset":count,"floatCount":n}));
            count += n;
        }
    }
    for h in used {
        let mut w = Writer {
            m,
            f: &m.functions[h],
            info: &info[h],
            adapters: &adapters,
            out: &mut source,
            temps: BTreeSet::new(),
            at: m.functions.get_span(h),
        };
        w.function(h)?;
    }
    source.push_str(&format!(
        "half4 main(float2 p){{return half4(f{}(p));}}\n",
        root.index()
    ));
    Ok(
        json!({"source":source,"bindings":{"floatCount":count,"wgslSize":wgsl_size,
        "uniforms":uniforms,"children":children}}),
    )
}

struct Writer<'a> {
    m: &'a Module,
    f: &'a Function,
    info: &'a FunctionInfo,
    adapters: &'a [Func],
    out: &'a mut String,
    temps: BTreeSet<Expr>,
    at: Span,
}

fn literal(l: Literal, at: Span) -> Result<String> {
    match l {
        Literal::F32(x) => Ok(format!("{x:?}")),
        Literal::I32(x) => Ok(x.to_string()),
        Literal::Bool(x) => Ok(x.to_string()),
        _ => fail(at, format!("Unsupported SkSL literal {l:?}")),
    }
}

fn math(fun: M, at: Span) -> Result<String> {
    match fun {
        M::Abs
        | M::Min
        | M::Max
        | M::Clamp
        | M::Cos
        | M::Sin
        | M::Tan
        | M::Acos
        | M::Asin
        | M::Atan
        | M::Radians
        | M::Degrees
        | M::Ceil
        | M::Floor
        | M::Fract
        | M::Exp
        | M::Exp2
        | M::Log
        | M::Log2
        | M::Pow
        | M::Dot
        | M::Cross
        | M::Distance
        | M::Length
        | M::Normalize
        | M::Reflect
        | M::Refract
        | M::Sign
        | M::Mix
        | M::Step
        | M::SmoothStep
        | M::Sqrt
        | M::InverseSqrt => Ok(format!("{fun:?}").to_ascii_lowercase()),
        M::Atan2 => Ok("atan".into()),
        _ => fail(at, format!("Unsupported SkSL math function {fun:?}")),
    }
}

impl Writer<'_> {
    fn ty(&self, e: Expr) -> &T {
        self.info[e].ty.inner_with(&self.m.types)
    }

    fn constant(&self, e: Expr) -> Result<String> {
        let arena = &self.m.global_expressions;
        let at = arena.get_span(e);
        match &arena[e] {
            E::Literal(l) => literal(*l, at),
            E::Constant(c) => self.constant(self.m.constants[*c].init),
            E::Compose { ty, components } => {
                let name = type_name(&self.m.types[*ty].inner, at)?;
                let values = components
                    .iter()
                    .map(|&e| self.constant(e))
                    .collect::<Result<Vec<_>>>()?;
                Ok(format!("{name}({})", values.join(",")))
            }
            E::Splat { value, size } => {
                let name = match self.m.global_expressions[*value] {
                    E::Literal(Literal::F32(_)) => "float",
                    E::Literal(Literal::I32(_)) => "int",
                    _ => return fail(at, "Unsupported constant splat"),
                };
                Ok(format!("{name}{}({})", *size as u8, self.constant(*value)?))
            }
            _ => fail(at, "Unsupported SkSL constant"),
        }
    }

    fn args(&self, args: &[Expr]) -> Result<String> {
        Ok(args
            .iter()
            .map(|&e| self.value(e))
            .collect::<Result<Vec<_>>>()?
            .join(","))
    }

    fn value(&self, e: Expr) -> Result<String> {
        if self.temps.contains(&e) {
            return Ok(format!("t{}", e.index()));
        }
        let at = self.f.expressions.get_span(e);
        let name = || type_name(self.ty(e), at);
        let val = |e| self.value(e);
        Ok(match self.f.expressions[e] {
            E::Literal(l) => literal(l, at)?,
            E::Constant(c) => self.constant(self.m.constants[c].init)?,
            E::FunctionArgument(i) => format!("a{i}"),
            E::LocalVariable(v) => format!("v{}", v.index()),
            E::Load { pointer } => val(pointer)?,
            E::AccessIndex { base, index } => {
                if matches!(self.f.expressions[base], E::GlobalVariable(_)) {
                    format!("u{index}")
                } else {
                    format!("{}[{index}]", val(base)?)
                }
            }
            E::Swizzle {
                size,
                vector,
                pattern,
            } => {
                let suffix: String = pattern
                    .iter()
                    .take(size as usize)
                    .map(|c| b"xyzw"[*c as usize] as char)
                    .collect();
                format!("{}.{suffix}", val(vector)?)
            }
            E::ZeroValue(_) => format!("{}(0)", name()?),
            E::Compose { ref components, .. } => format!("{}({})", name()?, self.args(components)?),
            E::Splat { value, .. } => format!("{}({})", name()?, val(value)?),
            E::As { expr, .. } => format!("{}({})", name()?, val(expr)?),
            E::Unary { op, expr } => {
                let symbol = match op {
                    UnaryOperator::Negate => "-",
                    UnaryOperator::LogicalNot => "!",
                    _ => return fail(at, "Unsupported SkSL bitwise operation"),
                };
                format!("({symbol}{})", val(expr)?)
            }
            E::Binary { op, left, right } => self.binary(op, left, right, at)?,
            E::Select {
                condition,
                accept,
                reject,
            } if matches!(self.ty(condition), T::Scalar(_)) => {
                format!("({}?{}:{})", val(condition)?, val(accept)?, val(reject)?)
            }
            E::Math {
                fun,
                arg,
                arg1,
                arg2,
                arg3,
            } => {
                let args = [Some(arg), arg1, arg2, arg3]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>();
                format!("{}({})", math(fun, at)?, self.args(&args)?)
            }
            E::Relational { fun, argument } => {
                let T::Vector { size, .. } = self.ty(argument) else {
                    return fail(at, "Expected bool vector");
                };
                let op = match fun {
                    R::All => "&&",
                    R::Any => "||",
                    _ => return fail(at, "Unsupported relational function"),
                };
                let v = val(argument)?;
                let terms = (0..*size as u8)
                    .map(|i| format!("{v}[{i}]"))
                    .collect::<Vec<_>>();
                format!("({})", terms.join(op))
            }
            ref other => return fail(at, format!("Unsupported SkSL expression {other:?}")),
        })
    }

    fn binary(&self, op: B, left: Expr, right: Expr, at: Span) -> Result<String> {
        let symbol = match op {
            B::Add => "+",
            B::Subtract => "-",
            B::Multiply => "*",
            B::Divide => "/",
            B::Equal => "==",
            B::NotEqual => "!=",
            B::Less => "<",
            B::LessEqual => "<=",
            B::Greater => ">",
            B::GreaterEqual => ">=",
            B::LogicalAnd => "&&",
            B::LogicalOr => "||",
            _ => return fail(at, format!("Unsupported SkSL operator {op:?}")),
        };
        let a = self.value(left)?;
        let b = self.value(right)?;
        // WGSL vector comparisons are component-wise, including equality.
        if let T::Vector { size, .. } = self.ty(left)
            && matches!(
                op,
                B::Less | B::LessEqual | B::Greater | B::GreaterEqual | B::Equal | B::NotEqual
            )
        {
            let n = *size as u8;
            let terms = (0..n)
                .map(|i| format!("{a}[{i}]{symbol}{b}[{i}]"))
                .collect::<Vec<_>>();
            return Ok(format!("bool{n}({})", terms.join(",")));
        }
        Ok(format!("({a}{symbol}{b})"))
    }

    fn function(&mut self, h: Func) -> Result<()> {
        let ty = |t: Handle<naga::Type>| type_name(&self.m.types[t].inner, self.at);
        let result = self
            .f
            .result
            .as_ref()
            .map(|r| ty(r.ty))
            .transpose()?
            .unwrap_or("void".into());
        let args = self
            .f
            .arguments
            .iter()
            .enumerate()
            .map(|(i, a)| Ok(format!("{} a{i}", ty(a.ty)?)))
            .collect::<Result<Vec<_>>>()?;
        self.out
            .push_str(&format!("{result} f{}({}){{\n", h.index(), args.join(",")));
        for (v, local) in self.f.local_variables.iter() {
            let name = type_name(
                &self.m.types[local.ty].inner,
                self.f.local_variables.get_span(v),
            )?;
            let init = match local.init {
                Some(e) => self.value(e)?,
                None => format!("{name}(0)"),
            };
            self.out
                .push_str(&format!("{name} v{}={init};\n", v.index()));
        }
        self.block(&self.f.body)?;
        self.out.push_str("}\n");
        Ok(())
    }

    fn temp(&mut self, e: Expr, value: String) -> Result<()> {
        let ty = type_name(self.ty(e), self.f.expressions.get_span(e))?;
        self.out
            .push_str(&format!("{ty} t{}={value};\n", e.index()));
        self.temps.insert(e);
        Ok(())
    }

    fn block(&mut self, block: &Block) -> Result<()> {
        for (i, (s, &at)) in block.span_iter().enumerate() {
            match s {
                // Materialize at Naga's evaluation point. A later store must not
                // change a load, and both arguments of select have run already.
                S::Emit(range) => {
                    for e in range.clone() {
                        if !matches!(self.ty(e), T::Pointer { .. } | T::ValuePointer { .. }) {
                            self.temp(e, self.value(e)?)?;
                        }
                    }
                }
                S::Block(b) => {
                    self.out.push_str("{\n");
                    self.block(b)?;
                    self.out.push_str("}\n");
                }
                S::If {
                    condition,
                    accept,
                    reject,
                } => {
                    self.out
                        .push_str(&format!("if({}){{\n", self.value(*condition)?));
                    self.block(accept)?;
                    if !reject.is_empty() {
                        self.out.push_str("}else{\n");
                        self.block(reject)?;
                    }
                    self.out.push_str("}\n");
                }
                S::Call {
                    function,
                    arguments,
                    result,
                } => {
                    let args = self.args(arguments)?;
                    let value = match self.adapters.iter().position(|h| h == function) {
                        Some(i) => format!("float4(c{i}.eval({args}))"),
                        None => format!("f{}({args})", function.index()),
                    };
                    if let Some(e) = result {
                        self.temp(*e, value)?;
                    } else {
                        self.out.push_str(&format!("{value};\n"));
                    }
                }
                S::Store { pointer, value } => self.out.push_str(&format!(
                    "{}={};\n",
                    self.value(*pointer)?,
                    self.value(*value)?
                )),
                S::Return { value: Some(e) } => {
                    self.out.push_str(&format!("return {};\n", self.value(*e)?))
                }
                S::Return { value: None } => self.out.push_str("return;\n"),
                S::Loop {
                    body,
                    continuing,
                    break_if: None,
                } => {
                    let previous = i.checked_sub(1).map(|j| &block[j]);
                    self.counted_loop(at, previous, body, continuing)?;
                }
                S::Break => self.out.push_str("break;\n"),
                S::Continue => self.out.push_str("continue;\n"),
                S::Switch { .. } => return fail(at, "Unsupported SkSL switch, use if/else"),
                S::Loop { .. } => return fail(at, "Unsupported SkSL loop, use a bounded for loop"),
                S::Kill => return fail(at, "Unsupported SkSL discard"),
                _ => return fail(at, "Unsupported SkSL side effect"),
            }
        }
        Ok(())
    }

    // Naga lowers WGSL for loops into an initial store (or a function
    // initializer), a leading guard/break, a body block and a continuing store.
    // Recover only canonical integer loops that SkSL can statically unroll.
    fn counted_loop(
        &mut self,
        at: Span,
        previous: Option<&S>,
        body: &Block,
        continuing: &Block,
    ) -> Result<()> {
        let invalid = || {
            Error(
                at,
                "Expected a bounded for loop with constant i32 limits and ++ or --".into(),
            )
        };
        let expr = &self.f.expressions;
        let mut parts = body.iter().filter(|s| !matches!(s, S::Emit(_)));
        let Some(S::If {
            condition,
            accept,
            reject,
        }) = parts.next()
        else {
            return Err(invalid());
        };
        let Some(S::Block(inner)) = parts.next() else {
            return Err(invalid());
        };
        if parts.next().is_some() || !accept.is_empty() || !matches!(&reject[..], [S::Break]) {
            return Err(invalid());
        }
        let E::Binary { op, left, right } = expr[*condition] else {
            return Err(invalid());
        };
        let E::Load { pointer } = expr[left] else {
            return Err(invalid());
        };
        let E::LocalVariable(v) = expr[pointer] else {
            return Err(invalid());
        };
        let mut whole = at;
        whole.subsume(self.f.local_variables.get_span(v));
        if whole != at || writes(inner, pointer) {
            return Err(invalid());
        }
        let mut updates = continuing.iter().filter(|s| !matches!(s, S::Emit(_)));
        let Some(S::Store { pointer: p, value }) = updates.next() else {
            return Err(invalid());
        };
        let E::Binary {
            op: step,
            left: load,
            right: one,
        } = expr[*value]
        else {
            return Err(invalid());
        };
        if updates.next().is_some()
            || *p != pointer
            || !matches!(expr[load],E::Load{pointer:q} if q==pointer)
            || !matches!(expr[one], E::Literal(Literal::I32(1)))
        {
            return Err(invalid());
        }
        let init = match (self.f.local_variables[v].init, previous) {
            (Some(e), _) => e,
            (None, Some(S::Store { pointer: p, value })) if *p == pointer => *value,
            _ => return Err(invalid()),
        };
        let int = |h: Expr| match expr[h] {
            E::Literal(Literal::I32(x)) => Ok(x),
            E::Constant(c) => match self.m.global_expressions[self.m.constants[c].init] {
                E::Literal(Literal::I32(x)) => Ok(x),
                _ => Err(invalid()),
            },
            _ => Err(invalid()),
        };
        let (start, end) = (int(init)?, int(right)?);
        let (cmp, update) = match (op, step) {
            (B::Less, B::Add) => ("<", "++"),
            (B::LessEqual, B::Add) if end < i32::MAX => ("<=", "++"),
            (B::Greater, B::Subtract) => (">", "--"),
            (B::GreaterEqual, B::Subtract) if end > i32::MIN => (">=", "--"),
            _ => return Err(invalid()),
        };
        let id = v.index();
        self.out.push_str(&format!(
            "for(int i{id}={start};i{id}{cmp}{end};{update}i{id}){{\nv{id}=i{id};\n"
        ));
        self.block(inner)?;
        self.out.push_str("}\n");
        Ok(())
    }
}

fn writes(block: &Block, p: Expr) -> bool {
    block.iter().any(|s| match s {
        S::Store { pointer, .. } => *pointer == p,
        S::If { accept, reject, .. } => writes(accept, p) || writes(reject, p),
        S::Block(b) => writes(b, p),
        S::Loop {
            body, continuing, ..
        } => writes(body, p) || writes(continuing, p),
        _ => false,
    })
}
