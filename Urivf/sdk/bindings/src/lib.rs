// SPDX-License-Identifier: BSD-3-Clause
use serde_json::{json, Value};
use syn::{FnArg, GenericArgument, Item, Lit, Pat, PathArguments, ReturnType, Type, Visibility};
use wasm_bindgen::prelude::*;

fn type_name(ty: &Type) -> Result<(String, Vec<&Type>), String> {
    if let Type::Tuple(tuple) = ty {
        if tuple.elems.is_empty() {
            return Ok(("()".into(), vec![]));
        }
    }
    if let Type::Path(path) = ty {
        if path.qself.is_none() && path.path.segments.len() == 1 {
            let segment = &path.path.segments[0];
            let args = match &segment.arguments {
                PathArguments::None => vec![],
                PathArguments::AngleBracketed(params) => params
                    .args
                    .iter()
                    .map(|arg| match arg {
                        GenericArgument::Type(ty) => Ok(ty),
                        _ => Err("Expected a wire type"),
                    })
                    .collect::<Result<_, _>>()?,
                _ => return Err("Unsupported type arguments".into()),
            };
            return Ok((segment.ident.to_string(), args));
        }
    }
    Err("Expected an owned Urivf wire type".into())
}

fn wire_type(ty: &Type) -> Result<Value, String> {
    let (name, args) = type_name(ty)?;
    match (name.as_str(), args.as_slice()) {
        ("Vec" | "Option", [inner]) => Ok(json!([name, wire_type(inner)?])),
        (
            "String" | "bool" | "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "i64" | "u64" | "f64"
            | "()",
            [],
        ) => Ok(json!(name)),
        _ => Err(format!("Unsupported Urivf wire type {name}")),
    }
}

fn command(function: syn::ItemFn) -> Result<Value, String> {
    let sig = function.sig;
    if sig.asyncness.is_some()
        || sig.unsafety.is_some()
        || sig.abi.is_some()
        || !sig.generics.params.is_empty()
        || sig.generics.where_clause.is_some()
        || sig.variadic.is_some()
        || function
            .attrs
            .iter()
            .any(|a| a.path().is_ident("cfg") || a.path().is_ident("cfg_attr"))
    {
        return Err("Expected an unconditional synchronous Rust function".into());
    }
    let mut inputs = sig.inputs.iter();
    let input = match (inputs.next(), inputs.next()) {
        (None, None) => Value::Null,
        (Some(FnArg::Typed(arg)), None) if matches!(&*arg.pat, Pat::Ident(_)) => {
            wire_type(&arg.ty)?
        }
        _ => return Err("Expected zero or one named input".into()),
    };
    let output = match &sig.output {
        ReturnType::Type(_, ty) => {
            let (name, args) = type_name(ty)?;
            match (name.as_str(), args.as_slice()) {
                ("Result", [result, err]) if matches!(err, Type::Path(p) if p.path.is_ident("BackendError")) => {
                    wire_type(result)?
                }
                _ => return Err("Expected Result<T, BackendError>".into()),
            }
        }
        _ => return Err("Expected Result<T, BackendError>".into()),
    };
    Ok(json!({"name": sig.ident.to_string(), "input": input, "output": output}))
}

fn read_contract(source: &str) -> Result<Value, String> {
    let file = syn::parse_file(source).map_err(|e| e.to_string())?;
    let mut namespace = None;
    let mut commands = vec![];
    for item in file.items {
        match item {
            Item::Const(item) if item.ident == "NAMESPACE" => {
                if let syn::Expr::Lit(expr) = *item.expr {
                    if let Lit::Str(literal) = expr.lit {
                        if namespace.replace(literal.value()).is_some() {
                            return Err("Duplicate NAMESPACE".into());
                        }
                        continue;
                    }
                }
                return Err("Expected a string literal for NAMESPACE".into());
            }
            Item::Fn(function) if matches!(function.vis, Visibility::Public(_)) => {
                let name = function.sig.ident.to_string();
                commands.push(command(function).map_err(|err| format!("{name}: {err}"))?);
            }
            _ => {}
        }
    }
    if commands.is_empty() {
        return Err("Expected at least one pub fn".into());
    }
    Ok(json!({"namespace": namespace.ok_or("Missing NAMESPACE")?, "commands": commands}))
}

#[wasm_bindgen]
pub fn parse_contract(source: &str) -> Result<String, JsError> {
    read_contract(source)
        .map(|contract| contract.to_string())
        .map_err(|error| JsError::new(&error))
}
