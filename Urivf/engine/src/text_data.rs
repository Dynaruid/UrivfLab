// SPDX-License-Identifier: BSD-3-Clause
use std::{mem::size_of_val, ptr};
use windows::{
    core::{implement, Error, Ref, Result, BOOL, HRESULT},
    Win32::{
        Foundation::*,
        System::{Com::*, Memory::*, Ole::CF_UNICODETEXT},
        UI::Shell::SHCreateStdEnumFmtEtc,
    },
};

/// The caller owns each returned STGMEDIUM and releases it with ReleaseStgMedium.
pub fn formatted_text(text: &[u16]) -> IDataObject {
    let mut terminated = text.to_vec();
    terminated.push(0);
    TextData(terminated).into()
}

fn unicode_format() -> FORMATETC {
    FORMATETC {
        cfFormat: CF_UNICODETEXT.0,
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
        ..Default::default()
    }
}
#[implement(IDataObject)]
struct TextData(Vec<u16>);

impl TextData_Impl {
    fn copy(&self, memory: HGLOBAL) -> Result<()> {
        if memory.is_invalid() {
            return Err(Error::from_hresult(DV_E_TYMED));
        }
        unsafe {
            if GlobalSize(memory) < size_of_val(self.0.as_slice()) {
                return Err(Error::from_hresult(STG_E_MEDIUMFULL));
            }
            let dest = GlobalLock(memory);
            if dest.is_null() {
                return Err(Error::from_hresult(E_OUTOFMEMORY));
            }
            ptr::copy_nonoverlapping(self.0.as_ptr(), dest.cast::<u16>(), self.0.len());
            let _ = GlobalUnlock(memory);
        }
        Ok(())
    }
}

impl IDataObject_Impl for TextData_Impl {
    fn QueryGetData(&self, format: *const FORMATETC) -> HRESULT {
        let Some(f) = (unsafe { format.as_ref() }) else {
            return E_INVALIDARG;
        };
        let allowed = unicode_format();
        if f.cfFormat != allowed.cfFormat {
            DV_E_FORMATETC
        } else if f.dwAspect != allowed.dwAspect {
            DV_E_DVASPECT
        } else if f.tymed & allowed.tymed == 0 {
            DV_E_TYMED
        } else if f.lindex != -1 {
            DV_E_LINDEX
        } else {
            S_OK
        }
    }
    fn GetData(&self, f: *const FORMATETC) -> Result<STGMEDIUM> {
        self.QueryGetData(f).ok()?;
        let memory = unsafe { GlobalAlloc(GMEM_MOVEABLE, size_of_val(self.0.as_slice()))? };
        if let Err(e) = self.copy(memory) {
            let _ = unsafe { GlobalFree(Some(memory)) };
            return Err(e);
        }
        Ok(STGMEDIUM {
            tymed: TYMED_HGLOBAL.0 as u32,
            u: STGMEDIUM_0 { hGlobal: memory },
            ..Default::default()
        })
    }
    fn GetDataHere(&self, f: *const FORMATETC, medium: *mut STGMEDIUM) -> Result<()> {
        self.QueryGetData(f).ok()?;
        let medium = unsafe { medium.as_ref() }
            .filter(|m| m.tymed == TYMED_HGLOBAL.0 as u32)
            .ok_or_else(|| Error::from_hresult(DV_E_TYMED))?;
        self.copy(unsafe { medium.u.hGlobal })
    }
    fn GetCanonicalFormatEtc(&self, f: *const FORMATETC, out: *mut FORMATETC) -> HRESULT {
        if f.is_null() || out.is_null() {
            return E_INVALIDARG;
        }
        unsafe {
            ptr::copy(f, out, 1);
            (*out).ptd = ptr::null_mut();
        }
        DATA_S_SAMEFORMATETC
    }
    fn SetData(&self, _: *const FORMATETC, _: *const STGMEDIUM, _: BOOL) -> Result<()> {
        Err(Error::from_hresult(E_ACCESSDENIED))
    }
    fn EnumFormatEtc(&self, direction: u32) -> Result<IEnumFORMATETC> {
        if direction != DATADIR_GET.0 as u32 {
            return Err(Error::from_hresult(E_ACCESSDENIED));
        }
        unsafe { SHCreateStdEnumFmtEtc(&[unicode_format()]) }
    }
    fn DAdvise(&self, _: *const FORMATETC, _: u32, _: Ref<IAdviseSink>) -> Result<u32> {
        Err(Error::from_hresult(OLE_E_ADVISENOTSUPPORTED))
    }
    fn DUnadvise(&self, _: u32) -> Result<()> {
        Err(Error::from_hresult(OLE_E_ADVISENOTSUPPORTED))
    }
    fn EnumDAdvise(&self) -> Result<IEnumSTATDATA> {
        Err(Error::from_hresult(OLE_E_ADVISENOTSUPPORTED))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Ole::ReleaseStgMedium;
    #[test]
    fn transfers_a_separate_unicode_hglobal() {
        let body: Vec<_> = "한🙂".encode_utf16().collect();
        let data = formatted_text(&body);
        let mut f = unicode_format();
        unsafe {
            let mut medium = data.GetData(&f).unwrap();
            let mem = medium.u.hGlobal;
            let ptr = GlobalLock(mem);
            assert!(!ptr.is_null());
            assert_eq!(
                std::slice::from_raw_parts(ptr.cast::<u16>(), body.len() + 1),
                [0xd55c, 0xd83d, 0xde42, 0]
            );
            let _ = GlobalUnlock(mem);
            data.GetDataHere(&f, &mut medium).unwrap();
            ReleaseStgMedium(&mut medium);
            f.lindex = 1;
            assert_eq!(data.QueryGetData(&f), DV_E_LINDEX);
        }
    }
}
