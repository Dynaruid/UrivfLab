// SPDX-License-Identifier: BSD-3-Clause
use serde_derive_internals::attr::RenameRule;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use syn::{
    ext::IdentExt, Attribute, Fields, GenericArgument, Item, LitStr, PathArguments, Type, UseTree,
};

pub fn type_name(ty: &Type) -> Result<(String, Vec<&Type>), String> {
    if matches!(ty, Type::Tuple(t) if t.elems.is_empty()) {
        return Ok(("()".into(), vec![]));
    }
    let Type::Path(path) = ty else {
        return Err("Expected an owned Urivf wire type".into());
    };
    if path.qself.is_some() || path.path.leading_colon.is_some() {
        return Err("Expected a crate-local wire type".into());
    }
    let mut names = vec![];
    let mut args = vec![];
    for segment in &path.path.segments {
        if !args.is_empty() {
            return Err("Unsupported type arguments".into());
        }
        names.push(segment.ident.to_string());
        match &segment.arguments {
            PathArguments::None => (),
            PathArguments::AngleBracketed(params) => {
                for arg in &params.args {
                    let GenericArgument::Type(arg) = arg else {
                        return Err("Expected a wire type".into());
                    };
                    args.push(arg);
                }
            }
            _ => return Err("Unsupported type arguments".into()),
        }
    }
    Ok((names.join("::"), args))
}

fn rename(attrs: &[Attribute], keyword: &str) -> Result<Option<String>, String> {
    let mut result = None;
    for attr in attrs {
        if attr.path().is_ident("cfg") || attr.path().is_ident("cfg_attr") {
            return Err("Conditional wire declarations are unsupported".into());
        }
        if attr.path().is_ident("serde") {
            attr.parse_nested_meta(|meta| {
                if !meta.path.is_ident(keyword) || result.is_some() {
                    return Err(meta.error("Unsupported or duplicate serde attribute"));
                }
                result = Some(meta.value()?.parse::<LitStr>()?.value());
                Ok(())
            })
            .map_err(|e| format!("serde attribute (expected {keyword}): {e}"))?;
        }
    }
    Ok(result)
}

fn imported(tree: &UseTree, name: &str, prefix: &str) -> Option<String> {
    match tree {
        UseTree::Path(p) => imported(&p.tree, name, &format!("{prefix}{}::", p.ident)),
        UseTree::Group(g) => g.items.iter().find_map(|item| imported(item, name, prefix)),
        UseTree::Name(n) if n.ident == name => Some(format!("{prefix}{}", n.ident)),
        UseTree::Rename(r) if r.rename == name => Some(format!("{prefix}{}", r.ident)),
        _ => None,
    }
}

fn import_path(items: &[Item], name: &str) -> Result<Option<String>, String> {
    let mut path = None;
    for item in items {
        if let Item::Use(import) = item {
            if let Some(found) = imported(&import.tree, name, "") {
                if import
                    .attrs
                    .iter()
                    .any(|a| a.path().is_ident("cfg") || a.path().is_ident("cfg_attr"))
                {
                    return Err(format!("Conditional import of wire type {name}"));
                }
                if path.replace(found).is_some() {
                    return Err(format!("Ambiguous import of wire type {name}"));
                }
            }
        }
    }
    Ok(path)
}

type ModuleLoader<'a> = dyn Fn(&str) -> Result<Vec<Item>, String> + 'a;
pub struct Resolver<'a> {
    modules: BTreeMap<String, Vec<Item>>,
    load: &'a ModuleLoader<'a>,
    pub types: BTreeMap<String, Value>,
    origins: BTreeMap<String, String>,
}

impl<'a> Resolver<'a> {
    pub fn new(items: Vec<Item>, load: &'a ModuleLoader<'a>) -> Self {
        Self {
            modules: BTreeMap::from([("crate::urivf_commands".into(), items)]),
            load,
            types: BTreeMap::new(),
            origins: BTreeMap::new(),
        }
    }

    fn module(&mut self, path: &str) -> Result<&[Item], String> {
        if !self.modules.contains_key(path) {
            let items = if let Some((parent, name)) = path.rsplit_once("::") {
                let module = self
                    .module(parent)?
                    .iter()
                    .find_map(|item| match item {
                        Item::Mod(m) if m.ident == name => Some(m),
                        _ => None,
                    })
                    .ok_or_else(|| format!("Unknown module {path}"))?;
                if module.attrs.iter().any(|a| {
                    ["cfg", "cfg_attr", "path"]
                        .iter()
                        .any(|key| a.path().is_ident(key))
                }) {
                    return Err(format!("Unsupported module attribute on {path}"));
                }
                match &module.content {
                    Some((_, items)) => items.clone(),
                    None => (self.load)(path)?,
                }
            } else {
                (self.load)(path)?
            };
            self.modules.insert(path.into(), items);
        }
        Ok(&self.modules[path])
    }

    pub fn wire(&mut self, module: &str, ty: &Type) -> Result<Value, String> {
        let (name, args) = type_name(ty)?;
        // A local model or an explicit crate import can shadow a prelude type.
        let items = self.module(module)?;
        let imported = import_path(items, &name)?;
        let shadowed = items.iter().any(|item| match item {
            Item::Struct(s) => s.ident == name,
            Item::Enum(e) => e.ident == name,
            Item::Type(t) => t.ident == name,
            _ => false,
        }) || imported.as_ref().is_some_and(|p| {
            !matches!(
                (name.as_str(), p.as_str()),
                ("String", "std::string::String" | "alloc::string::String")
                    | ("Vec", "std::vec::Vec" | "alloc::vec::Vec")
                    | ("Option", "std::option::Option" | "core::option::Option")
            ) && p
                .strip_prefix("std::primitive::")
                .or_else(|| p.strip_prefix("core::primitive::"))
                != Some(name.as_str())
        });
        match (name.as_str(), args.as_slice(), shadowed) {
            ("Vec" | "Option", [inner], false) => {
                return Ok(json!([name, self.wire(module, inner)?]))
            }
            (
                "String" | "bool" | "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "i64" | "u64"
                | "f64" | "()",
                [],
                false,
            ) => return Ok(json!(name)),
            (_, [], _) => (),
            _ => return Err(format!("Unsupported Urivf wire type {name}")),
        }
        let (mut scope, mut reference) = (module.to_owned(), name.clone());
        let mut seen = BTreeSet::new();
        loop {
            if !seen.insert((scope.clone(), reference.clone())) {
                return Err(format!("Cyclic import of {name}"));
            }
            let mut parts = reference.split("::").peekable();
            let first = *parts.peek().unwrap();
            match first {
                "crate" => {
                    parts.next();
                    scope = "crate".into();
                }
                "self" => {
                    parts.next();
                }
                "super" => {
                    while parts.peek() == Some(&"super") {
                        scope = scope
                            .rsplit_once("::")
                            .ok_or("Invalid super path")?
                            .0
                            .to_string();
                        parts.next();
                    }
                }
                _ => {
                    let import = import_path(self.module(&scope)?, first)?;
                    if let Some(import) = import {
                        let suffix = &reference[first.len()..];
                        reference = format!("{import}{suffix}");
                        if !["crate::", "self::", "super::"]
                            .iter()
                            .any(|s| import.starts_with(s))
                        {
                            return Err(format!("Unsupported external wire type {import}"));
                        }
                        continue;
                    }
                }
            }
            let mut parts: Vec<_> = parts.collect();
            let ident = parts.pop().ok_or("Expected a named type")?;
            for part in parts {
                scope.push_str("::");
                scope.push_str(part);
            }
            let item = self
                .module(&scope)?
                .iter()
                .find(|item| match item {
                    Item::Struct(s) => s.ident == ident,
                    Item::Enum(e) => e.ident == ident,
                    _ => false,
                })
                .cloned();
            if let Some(item) = item {
                let path = format!("{scope}::{ident}");
                let public_name = ident.trim_start_matches("r#");
                if let Some(previous) = self.origins.get(public_name) {
                    if previous != &path {
                        return Err(format!(
                            "Ambiguous wire type {public_name}: {previous} and {path}"
                        ));
                    }
                } else {
                    self.origins.insert(public_name.into(), path.clone());
                    let definition = self
                        .definition(&scope, item)
                        .map_err(|e| format!("{path}: {e}"))?;
                    self.types.insert(public_name.into(), definition);
                }
                return Ok(json!({"ref": public_name}));
            }
            if import_path(self.module(&scope)?, ident)?.is_none() {
                return Err(format!("Unsupported Urivf wire type {name}"));
            }
            reference = ident.to_owned();
        }
    }

    fn definition(&mut self, module: &str, item: Item) -> Result<Value, String> {
        let (ident, attrs, generics) = match &item {
            Item::Struct(s) => (&s.ident, &s.attrs, &s.generics),
            Item::Enum(e) => (&e.ident, &e.attrs, &e.generics),
            _ => unreachable!(),
        };
        if !generics.params.is_empty() {
            return Err("Generic wire declarations are unsupported".into());
        }
        let path = format!("{module}::{ident}");
        let rule = rename(attrs, "rename_all")?;
        let rule = match &rule {
            Some(rule) => RenameRule::from_str(rule).map_err(|e| e.to_string())?,
            None => RenameRule::None,
        };
        let mut names = BTreeSet::new();
        match item {
            Item::Struct(s) => {
                let Fields::Named(fields) = s.fields else {
                    return Err("Expected named fields".into());
                };
                let mut result = vec![];
                for field in fields.named {
                    let rust = field.ident.unwrap();
                    let name = rename(&field.attrs, "rename")
                        .map_err(|e| format!("{rust}: {e}"))?
                        .unwrap_or_else(|| rule.apply_to_field(&rust.unraw().to_string()));
                    if !names.insert(name.clone()) {
                        return Err(format!("{rust}: duplicate serialized name {name}"));
                    }
                    let ty = self
                        .wire(module, &field.ty)
                        .map_err(|e| format!("{rust}: {e}"))?;
                    result.push(json!({"rust":rust.to_string(), "name":name, "type":ty}));
                }
                Ok(json!({"path":path,"fields":result}))
            }
            Item::Enum(e) => {
                let mut values = vec![];
                for v in e.variants {
                    if !matches!(v.fields, Fields::Unit) {
                        return Err(format!("{}: expected unit variant", v.ident));
                    }
                    let name = rename(&v.attrs, "rename")
                        .map_err(|e| format!("{}: {e}", v.ident))?
                        .unwrap_or_else(|| rule.apply_to_variant(&v.ident.unraw().to_string()));
                    if !names.insert(name.clone()) {
                        return Err(format!("{}: duplicate serialized name {name}", v.ident));
                    }
                    values.push(name);
                }
                if values.is_empty() {
                    return Err("Empty wire enum".into());
                }
                Ok(json!({"path":path,"values":values}))
            }
            _ => unreachable!(),
        }
    }
}
