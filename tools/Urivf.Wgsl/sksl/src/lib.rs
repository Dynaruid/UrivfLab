// SPDX-License-Identifier: BSD-3-Clause
//! Build-time WGSL validation and Skia RuntimeEffect generation. No host imports.
use naga::{
    Module, ShaderStage, Span,
    valid::{Capabilities, ValidationFlags, Validator},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::cell::RefCell;

mod writer;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    source: String,
    fragment: Option<String>,
    skia: Option<Skia>,
    /// Every entry point of a module that is no effect.
    entry_points: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Skia {
    entry_point: String,
    coordinates: Coordinates,
    children: Vec<Child>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Coordinates {
    Mesh,
    Local,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Child {
    name: String,
    sample: String,
}

struct Error(Span, String);
type Result<T> = std::result::Result<T, Error>;

fn fail<T>(at: Span, message: impl Into<String>) -> Result<T> {
    Err(Error(at, message.into()))
}

fn function(module: &Module, name: &str) -> Result<naga::Handle<naga::Function>> {
    module
        .functions
        .iter()
        .find(|(_, f)| f.name.as_deref() == Some(name))
        .map(|(h, _)| h)
        .ok_or_else(|| Error(Span::UNDEFINED, format!("Missing WGSL function '{name}'")))
}

fn compile_request(request: Request) -> Value {
    let source = &request.source;
    let module = match naga::front::wgsl::parse_str(source) {
        Ok(m) => m,
        Err(e) => return json!({"error": e.emit_to_string(source)}),
    };
    let info = match Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module)
    {
        Ok(v) => v,
        Err(e) => return json!({"error": e.emit_to_string(source)}),
    };
    if let Some(mut expected) = request.entry_points {
        let mut found: Vec<_> = module.entry_points.iter().map(|e| e.name.clone()).collect();
        expected.sort();
        found.sort();
        if expected != found {
            return json!({"error":format!("1:1: Expected the entry points {}, found {}",
                expected.join(", "), found.join(", "))});
        }
    }
    let fragment = if let Some(name) = request.fragment {
        match module
            .entry_points
            .iter()
            .position(|e| e.stage == ShaderStage::Fragment && e.name == name)
        {
            Some(i) => Some(&module.entry_points[i].function),
            None => {
                return json!({"error":format!("1:1: Expected a fragment entry point named {name}")});
            }
        }
    } else {
        None
    };
    let Some(skia) = request.skia else {
        return json!({});
    };
    match writer::generate(&module, &info, skia, fragment) {
        Ok(value) => value,
        Err(Error(span, why)) => {
            let loc = span.location(source);
            json!({"error":format!("{}:{}: {why}", loc.line_number, loc.line_position)})
        }
    }
}

// Node instantiates a fresh copy per compilation. The same owned buffer holds
// the UTF-8 request and then the reply. Views expire on the next exported call.
thread_local! { static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) }; }

#[unsafe(no_mangle)]
pub extern "C" fn input(size: usize) -> *mut u8 {
    BUFFER.with_borrow_mut(|b| {
        b.resize(size, 0);
        b.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn compile() -> *const u8 {
    BUFFER.with_borrow_mut(|b| {
        let reply = match serde_json::from_slice(b) {
            Ok(request) => compile_request(request),
            Err(e) => json!({"error":format!("1:1: {e}")}),
        };
        *b = reply.to_string().into_bytes();
        b.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn output_size() -> usize {
    BUFFER.with_borrow(Vec::len)
}
