// SPDX-License-Identifier: BSD-3-Clause
use serde_json::{json, Value};
use syn::{FnArg, Item, Lit, Pat, ReturnType, Type, Visibility};
use wasm_bindgen::prelude::*;

mod wire;
use wire::{type_name, Resolver};

fn command(function: syn::ItemFn, resolver: &mut Resolver) -> Result<Value, String> {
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
            resolver.wire("crate::urivf_commands", &arg.ty)?
        }
        _ => return Err("Expected zero or one named input".into()),
    };
    let output = match &sig.output {
        ReturnType::Type(_, ty) => {
            let (name, args) = type_name(ty)?;
            match (name.as_str(), args.as_slice()) {
                ("Result", [result, err]) if matches!(err, Type::Path(p) if p.path.is_ident("BackendError")) => {
                    resolver.wire("crate::urivf_commands", result)?
                }
                _ => return Err("Expected Result<T, BackendError>".into()),
            }
        }
        _ => return Err("Expected Result<T, BackendError>".into()),
    };
    Ok(json!({"name": sig.ident.to_string(), "input": input, "output": output}))
}

fn read_contract(
    source: &str,
    load: &impl Fn(&str) -> Result<Vec<Item>, String>,
) -> Result<Value, String> {
    let file = syn::parse_file(source).map_err(|e| e.to_string())?;
    let mut resolver = Resolver::new(file.items.clone(), load);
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
                commands.push(
                    command(function, &mut resolver).map_err(|err| format!("{name}: {err}"))?,
                );
            }
            _ => {}
        }
    }
    if commands.is_empty() {
        return Err("Expected at least one pub fn".into());
    }
    Ok(
        json!({"namespace": namespace.ok_or("Missing NAMESPACE")?, "commands": commands, "types": resolver.types}),
    )
}

#[wasm_bindgen]
pub fn parse_contract(source: &str, loader: &js_sys::Function) -> Result<String, JsError> {
    read_contract(source, &|module| {
        let source = loader
            .call1(&JsValue::NULL, &JsValue::from_str(module))
            .map_err(|e| format!("Cannot load {module}: {e:?}"))?
            .as_string()
            .ok_or_else(|| format!("Missing source for {module}"))?;
        syn::parse_file(&source)
            .map(|f| f.items)
            .map_err(|e| format!("{module}: {e}"))
    })
    .map(|contract| contract.to_string())
    .map_err(|error| JsError::new(&error))
}
