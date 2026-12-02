// SPDX-License-Identifier: BSD-3-Clause
#![cfg(all(windows, feature = "win32-input"))]
use std::rc::Rc;
use urivf_engine::{
    acp::{AcpDocument, StoreCallbacks},
    document::{Owner, Selection, TextDocument, Value},
    tsf::TsfDocument,
};
use windows::{
    core::{implement, w, IUnknown, Interface, Ref, Result},
    Win32::{
        Foundation::HWND,
        System::Com::*,
        UI::{TextServices::*, WindowsAndMessaging::*},
    },
};

#[implement(ITfCompositionSink)]
struct CompositionSink;
impl ITfCompositionSink_Impl for CompositionSink_Impl {
    fn OnCompositionTerminated(&self, _: u32, _: Ref<ITfComposition>) -> Result<()> {
        Ok(())
    }
}

#[implement(ITfEditSession)]
struct Compose {
    context: ITfContext,
    result: Rc<std::cell::RefCell<Option<ITfComposition>>>,
    commit: bool,
}
impl ITfEditSession_Impl for Compose_Impl {
    fn DoEditSession(&self, cookie: u32) -> Result<()> {
        unsafe {
            let range = self.context.GetStart(cookie)?;
            range.ShiftEndToRange(cookie, &self.context.GetEnd(cookie)?, TF_ANCHOR_END)?;
            range.SetText(cookie, 0, &"한글".encode_utf16().collect::<Vec<_>>())?;
            let compositions: ITfContextComposition = self.context.cast()?;
            let sink: ITfCompositionSink = CompositionSink.into();
            let composing = compositions.StartComposition(cookie, &range, &sink)?;
            if self.commit {
                composing.EndComposition(cookie)?;
            } else {
                self.result.replace(Some(composing));
            }
        }
        Ok(())
    }
}
#[test]
fn tsf_releases_its_native_context_subscription_before_pop() {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
        struct Apartment;
        impl Drop for Apartment {
            fn drop(&mut self) {
                unsafe {
                    CoUninitialize();
                }
            }
        }
        let _apartment = Apartment;
        let manager: ITfThreadMgr =
            CoCreateInstance(&CLSID_TF_ThreadMgr, None, CLSCTX_INPROC_SERVER).unwrap();
        let client = manager.Activate().unwrap();
        let document = manager.CreateDocumentMgr().unwrap();
        struct Window(HWND);
        impl Drop for Window {
            fn drop(&mut self) {
                let _ = unsafe { DestroyWindow(self.0) };
            }
        }
        let window = Window(
            CreateWindowExW(
                Default::default(),
                w!("STATIC"),
                w!("TSF test"),
                WS_POPUP,
                0,
                0,
                80,
                60,
                None,
                None,
                None,
                None,
            )
            .unwrap(),
        );
        let initial = Value {
            text: "한🙂".encode_utf16().collect(),
            selection: Selection {
                anchor: 3,
                focus: 1,
            },
            ..Value::default()
        };
        let source = Rc::new(
            TextDocument::new(
                Owner {
                    id: "source".into(),
                    generation: 1,
                },
                initial.clone(),
                64,
            )
            .unwrap(),
        );
        let queue = Rc::new(std::cell::RefCell::new(Vec::new()));
        let pending = Rc::clone(&queue);
        let endpoint = AcpDocument::new(
            window.0,
            source,
            StoreCallbacks {
                post: Box::new(move |f| pending.borrow_mut().push(f)),
                changed: Box::new(|_, _| {}),
                screen: Box::new(|_| None),
                hit: Box::new(|_, _| None),
            },
        )
        .unwrap();
        let store: IUnknown = endpoint.store().cast().unwrap();
        let mut context = None;
        let mut cookie = 0;
        document
            .CreateContext(client, 0, &store, &mut context, &mut cookie)
            .unwrap();
        let context = context.unwrap();
        document.Push(&context).unwrap();
        let shadow = Rc::new(
            TextDocument::new(
                Owner {
                    id: "tsf".into(),
                    generation: 1,
                },
                Value::default(),
                64,
            )
            .unwrap(),
        );
        let mut binding = TsfDocument::attach(context.clone(), shadow.clone()).unwrap();
        binding.refresh(client).unwrap();
        assert_eq!(shadow.snapshot().unwrap().1, initial);
        // A newly created TSF context has no active composition.
        assert!(!binding.cancel_composition().unwrap());
        let active = Rc::new(std::cell::RefCell::new(None));
        let session: ITfEditSession = Compose {
            context: context.clone(),
            result: active.clone(),
            commit: false,
        }
        .into();
        context
            .RequestEditSession(client, &session, TF_ES_SYNC | TF_ES_READWRITE)
            .unwrap()
            .ok()
            .unwrap();
        binding.refresh(client).unwrap();
        let composed = shadow.snapshot().unwrap().1;
        assert_eq!(String::from_utf16(&composed.text).unwrap(), "한글");
        assert_eq!(composed.composing, Some(0..2));
        assert!(binding.cancel_composition().unwrap());
        binding.refresh(client).unwrap();
        assert!(shadow.snapshot().unwrap().1.composing.is_none());
        active.borrow_mut().take();
        let session: ITfEditSession = Compose {
            context: context.clone(),
            result: active,
            commit: true,
        }
        .into();
        context
            .RequestEditSession(client, &session, TF_ES_SYNC | TF_ES_READWRITE)
            .unwrap()
            .ok()
            .unwrap();
        binding.refresh(client).unwrap();
        let committed = shadow.snapshot().unwrap().1;
        assert_eq!(String::from_utf16(&committed.text).unwrap(), "한글");
        assert_eq!(committed.composing, None);
        binding.close().unwrap();
        assert!(binding.refresh(client).is_err());
        binding.close().unwrap();
        shadow.close();
        drop(binding);
        document.Pop(TF_POPF_ALL).unwrap();
        manager.Deactivate().unwrap();
    }
}
