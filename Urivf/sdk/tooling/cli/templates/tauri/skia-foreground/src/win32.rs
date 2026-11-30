// SPDX-License-Identifier: BSD-3-Clause
use std::{cell::Cell, marker::PhantomData, rc::Rc};

use windows::{
    core::{w, Error, IUnknown, Interface, Result, PCWSTR},
    Win32::{
        Foundation::{
            ERROR_CLASS_ALREADY_EXISTS, E_FAIL, E_INVALIDARG, HWND, LPARAM, LRESULT, POINT, RECT,
            WPARAM,
        },
        Graphics::{
            Direct2D::Common::D2D_RECT_F,
            Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP},
            Direct3D11::{
                D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_BOX,
                D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_SDK_VERSION,
            },
            DirectComposition::{
                DCompositionCreateDevice, IDCompositionDevice, IDCompositionScaleTransform,
                IDCompositionSurface, IDCompositionTarget, IDCompositionVisual,
            },
            Dxgi::{
                Common::{DXGI_ALPHA_MODE_PREMULTIPLIED, DXGI_FORMAT_B8G8R8A8_UNORM},
                IDXGIDevice, IDXGISurface,
            },
            Gdi::{
                CreateRectRgn, DeleteObject, GetSysColor, RedrawWindow, SetWindowRgn, COLOR_WINDOW,
                RDW_ERASE, RDW_FRAME, RDW_INVALIDATE, RDW_UPDATENOW,
            },
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
            Input::KeyboardAndMouse::{GetFocus, SetFocus},
            WindowsAndMessaging::{
                BeginDeferWindowPos, CreateWindowExW, DefWindowProcW, DeferWindowPos,
                DestroyWindow, EndDeferWindowPos, GetParent, GetSystemMetrics, GetWindow,
                IsWindowVisible, RegisterClassW, SetLayeredWindowAttributes, SetWindowTextW,
                ShowWindow, ES_AUTOVSCROLL, ES_MULTILINE, GW_HWNDPREV, HTTRANSPARENT, HWND_TOP,
                LWA_ALPHA, SBS_VERT, SET_WINDOW_POS_FLAGS, SM_CXVIRTUALSCREEN, SM_CXVSCROLL,
                SM_CYVIRTUALSCREEN, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE,
                SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, WINDOW_EX_STYLE, WINDOW_STYLE,
                WM_ERASEBKGND, WM_NCHITTEST, WNDCLASSW, WS_BORDER, WS_CHILD, WS_CLIPCHILDREN,
                WS_DISABLED, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_NOREDIRECTIONBITMAP,
                WS_EX_TRANSPARENT, WS_TABSTOP, WS_VSCROLL,
            },
        },
    },
};

pub use crate::win32_control_events::{NativeControlEvent, NativeControlEvents};
pub use crate::win32_pointer::{NativeHitRegion, NativePointer, NativePointerKind};
use crate::{ColorType, ForegroundFrame, FrameKey};

// Keep the comparison bounded even when a foreground fills the viewport.
const RETAINED_FOREGROUND_BYTES: usize = 1024 * 1024;

struct WindowPosition {
    hwnd: HWND,
    insert_after: HWND,
    bounds: RECT,
    flags: SET_WINDOW_POS_FLAGS,
}

struct ControlPlacement<'a> {
    control: &'a ControlWindow,
    bounds: RECT,
    clip: Option<RECT>,
    clip_changed: bool,
    size_changed: bool,
}

/// Positions siblings in one USER32 operation. Update the cached geometry
/// only after USER32 has applied the batch.
#[derive(Default)]
pub struct ChildWindowLayout<'a> {
    positions: Vec<WindowPosition>,
    controls: Vec<ControlPlacement<'a>>,
    foreground: Option<(&'a CompositionForeground, RECT)>,
    composition_window: Option<(&'a Cell<RECT>, RECT)>,
}

impl ChildWindowLayout<'_> {
    pub fn is_empty(&self) -> bool {
        self.positions.is_empty()
    }

    pub(super) fn show(&mut self, hwnd: HWND, insert_after: HWND, bounds: RECT) {
        self.positions.push(WindowPosition {
            hwnd,
            insert_after,
            bounds,
            flags: SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
        });
    }

    fn raise_label(&mut self, hwnd: HWND) {
        self.raise(hwnd, HWND_TOP);
    }

    fn raise(&mut self, hwnd: HWND, insert_after: HWND) {
        self.positions.push(WindowPosition {
            hwnd,
            insert_after,
            bounds: RECT::default(),
            flags: SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        });
    }

    pub fn move_webview(&mut self, hwnd: HWND, bounds: RECT, resize: bool) {
        let mut flags = SWP_NOZORDER | SWP_NOACTIVATE;
        if !resize {
            flags |= SWP_NOSIZE;
        }
        self.positions.push(WindowPosition {
            hwnd,
            insert_after: HWND_TOP,
            bounds,
            flags,
        });
    }

    pub fn apply(self) -> Result<()> {
        if self.is_empty() {
            if let Some((foreground, bounds)) = self.foreground {
                foreground.bounds.set(Some(bounds));
            }
            return Ok(());
        }
        for update in &self.controls {
            if update.clip_changed {
                update.control.set_clip(update.clip)?;
            }
        }
        unsafe {
            let mut batch = BeginDeferWindowPos(self.positions.len() as i32)?;
            for WindowPosition {
                hwnd,
                insert_after,
                bounds,
                flags,
            } in self.positions
            {
                batch = DeferWindowPos(
                    batch,
                    hwnd,
                    Some(insert_after),
                    bounds.left,
                    bounds.top,
                    bounds.right - bounds.left,
                    bounds.bottom - bounds.top,
                    flags,
                )?;
            }
            EndDeferWindowPos(batch)?;
        }
        for update in self.controls {
            if update.clip_changed || update.size_changed {
                update.control.repaint()?;
            }
            update.control.bounds.set(Some(update.bounds));
        }
        if let Some((foreground, bounds)) = self.foreground {
            foreground.bounds.set(Some(bounds));
        }
        if let Some((window, bounds)) = self.composition_window {
            window.set(bounds);
        }
        Ok(())
    }
}

pub struct PreparedForeground {
    key: FrameKey,
    bounds: RECT,
}

struct ChildWindow(HWND);

impl Drop for ChildWindow {
    fn drop(&mut self) {
        let _ = unsafe { DestroyWindow(self.0) };
    }
}

struct ForegroundWindow {
    target: IDCompositionTarget,
    window: ChildWindow,
}

impl ForegroundWindow {
    fn new(
        parent: HWND,
        device: &IDCompositionDevice,
        visual: &IDCompositionVisual,
    ) -> Result<Self> {
        let class = w!("UrivfSkiaForeground");
        unsafe {
            let instance = GetModuleHandleW(None)?.into();
            let atom = RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(foreground_proc),
                hInstance: instance,
                lpszClassName: class,
                ..Default::default()
            });
            if atom == 0 {
                let error = Error::from_thread();
                if error.code() != ERROR_CLASS_ALREADY_EXISTS.to_hresult() {
                    return Err(error);
                }
            }
            let window = ChildWindow(CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_NOREDIRECTIONBITMAP | WS_EX_TRANSPARENT,
                class,
                w!(""),
                WS_CHILD | WS_DISABLED,
                0,
                0,
                0,
                0,
                Some(parent),
                None,
                Some(instance),
                None,
            )?);
            let target = device.CreateTargetForHwnd(window.0, true)?;
            target.SetRoot(visual)?;
            Ok(Self { target, window })
        }
    }
}

unsafe extern "system" fn foreground_proc(
    hwnd: HWND,
    message: u32,
    wp: WPARAM,
    lp: LPARAM,
) -> LRESULT {
    match message {
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
        WM_ERASEBKGND => LRESULT(1),
        _ => unsafe { DefWindowProcW(hwnd, message, wp, lp) },
    }
}

/// Presents Skia pixels and, when requested, native control projections.
pub struct CompositionForeground {
    parent: HWND,
    device: IDCompositionDevice,
    visual: IDCompositionVisual,
    immediate: ID3D11DeviceContext,
    window: Option<ForegroundWindow>,
    buffer: Option<ForegroundBuffer>,
    bounds: Cell<Option<RECT>>,
    presented: Option<FrameKey>,
    projected: Option<ProjectedScene>,
    thread: PhantomData<Rc<()>>,
}

struct ForegroundBuffer {
    size: (i32, i32),
    surface: IDCompositionSurface,
    pixels: Vec<u8>,
    needs_commit: bool,
}

impl CompositionForeground {
    /// The parent belongs to this process and must outlive the foreground.
    pub fn new(parent: HWND) -> Result<Self> {
        unsafe {
            let mut device: Option<ID3D11Device> = None;
            let mut immediate = None;
            let mut open = |driver| {
                D3D11CreateDevice(
                    None,
                    driver,
                    Default::default(),
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                    None,
                    D3D11_SDK_VERSION,
                    Some(&mut device),
                    None,
                    Some(&mut immediate),
                )
            };
            open(D3D_DRIVER_TYPE_HARDWARE).or_else(|_| open(D3D_DRIVER_TYPE_WARP))?;
            let dxgi: IDXGIDevice = device.ok_or_else(|| Error::from_hresult(E_FAIL))?.cast()?;
            let device: IDCompositionDevice = DCompositionCreateDevice(&dxgi)?;
            let visual = device.CreateVisual()?;
            Ok(Self {
                parent,
                device,
                visual,
                immediate: immediate.ok_or_else(|| Error::from_hresult(E_FAIL))?,
                window: None,
                buffer: None,
                bounds: Cell::new(None),
                presented: None,
                projected: None,
                thread: PhantomData,
            })
        }
    }

    pub fn with_projected_controls(parent: HWND) -> Result<Self> {
        let mut foreground = Self::new(parent)?;
        foreground.projected = Some(ProjectedScene {
            root: unsafe { foreground.device.CreateVisual()? },
            controls: Vec::new(),
            color: None,
            capacity: RECT::default(),
            window_bounds: Cell::new(RECT::default()),
            foreground_bounds: None,
        });
        Ok(foreground)
    }

    pub fn prepare_window(&mut self, client: RECT) -> Result<()> {
        let Some(scene) = self.projected.as_mut() else {
            return Ok(());
        };
        if self.window.is_none() {
            // Reserve enough child-window geometry for a monitor transition.
            // The window has no redirection bitmap. Pixels live in the individual visuals.
            scene.capacity.right = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) };
            scene.capacity.bottom = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) };
            self.window = Some(ForegroundWindow::new(
                self.parent,
                &self.device,
                &scene.root,
            )?);
            unsafe { scene.root.AddVisual(&self.visual, true, None)? };
        }
        scene.capacity.right = scene.capacity.right.max(client.right);
        scene.capacity.bottom = scene.capacity.bottom.max(client.bottom);
        Ok(())
    }

    pub fn prepare(
        &mut self,
        frame: &ForegroundFrame,
        origin: POINT,
        clip: RECT,
    ) -> Result<Option<PreparedForeground>> {
        if self.presented.is_some_and(|key| {
            frame.key.owner_generation != key.owner_generation
                || frame.key.sequence <= key.sequence
                || frame.key.viewport_generation < key.viewport_generation
                || frame.key.renderer_generation < key.renderer_generation
        }) {
            return Err(Error::new(
                E_INVALIDARG,
                "Stale native platform-view foreground",
            ));
        }
        let left = clip.left.max(origin.x);
        let top = clip.top.max(origin.y);
        let right = clip.right.min(origin.x + frame.size.0);
        let bottom = clip.bottom.min(origin.y + frame.size.1);
        if right <= left || bottom <= top {
            return Ok(None);
        }
        let size = (right - left, bottom - top);
        let mut raster = frame
            .rasterize_as(ColorType::BGRA8888, (left - origin.x, top - origin.y), size)
            .map_err(|error| {
                Error::new(E_FAIL, format!("Skia foreground raster failed: {error:?}"))
            })?;
        let pixels = raster
            .peek_pixels()
            .ok_or_else(|| Error::from_hresult(E_FAIL))?;
        let bytes = pixels.bytes().ok_or_else(|| Error::from_hresult(E_FAIL))?;
        let stride = pixels.row_bytes();
        let Some(painted) = painted_bounds(bytes, stride, size) else {
            return Ok(None);
        };
        if self.window.is_none() {
            self.window = Some(ForegroundWindow::new(
                self.parent,
                &self.device,
                &self.visual,
            )?);
        }
        // On resize the displayed bitmap can follow the new paint origin
        // without waiting for a surface sized to the entire editor.
        let size = (painted.right - painted.left, painted.bottom - painted.top);
        let first_pixel = painted.top as usize * stride + painted.left as usize * 4;
        let (width, height) = size;
        let row_bytes = width as usize * 4;
        let rows = bytes[first_pixel..]
            .chunks(stride)
            .take(height as usize)
            .map(|row| &row[..row_bytes]);
        if self
            .buffer
            .as_ref()
            .is_none_or(|previous| previous.size != size)
        {
            let surface = unsafe {
                self.device.CreateSurface(
                    width as u32,
                    height as u32,
                    DXGI_FORMAT_B8G8R8A8_UNORM,
                    DXGI_ALPHA_MODE_PREMULTIPLIED,
                )?
            };
            self.buffer = Some(ForegroundBuffer {
                size,
                surface,
                pixels: Vec::new(),
                needs_commit: false,
            });
        }
        let buffer = self.buffer.as_mut().unwrap();
        // A position-only change can keep the presented surface with its child window.
        if !buffer.pixels.chunks_exact(row_bytes).eq(rows.clone()) {
            upload_pixels(
                &self.immediate,
                &buffer.surface,
                size,
                &bytes[first_pixel..],
                stride,
            )?;
            buffer.needs_commit = true;
            if row_bytes * height as usize <= RETAINED_FOREGROUND_BYTES {
                buffer.pixels.clear();
                for row in rows {
                    buffer.pixels.extend_from_slice(row);
                }
            }
        }
        Ok(Some(PreparedForeground {
            key: frame.key,
            bounds: RECT {
                left: left + painted.left,
                top: top + painted.top,
                right: left + painted.right,
                bottom: top + painted.bottom,
            },
        }))
    }

    pub fn queue_frame<'a>(
        &'a self,
        layout: &mut ChildWindowLayout<'a>,
        frame: &PreparedForeground,
    ) {
        self.queue_bounds(layout, frame.bounds);
    }

    pub fn queue_shift<'a>(&'a self, layout: &mut ChildWindowLayout<'a>, delta: POINT) {
        if let Some(bounds) = self.bounds.get() {
            self.queue_bounds(
                layout,
                RECT {
                    left: bounds.left + delta.x,
                    top: bounds.top + delta.y,
                    right: bounds.right + delta.x,
                    bottom: bounds.bottom + delta.y,
                },
            );
        }
    }

    pub fn queue_window<'a>(&'a self, layout: &mut ChildWindowLayout<'a>, restore_origin: bool) {
        if let Some((window, scene)) = self.window.as_ref().zip(self.projected.as_ref()) {
            if scene.window_bounds.get() != scene.capacity {
                layout.show(window.window.0, HWND_TOP, scene.capacity);
                layout.composition_window = Some((&scene.window_bounds, scene.capacity));
            } else if restore_origin {
                // WVR_VALIDRECTS can shift the child without resizing it.
                layout.positions.push(WindowPosition {
                    hwnd: window.window.0,
                    insert_after: HWND_TOP,
                    bounds: scene.capacity,
                    flags: SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
                });
            } else if !layout.is_empty() {
                layout.raise(window.window.0, HWND_TOP);
            }
        }
    }

    fn queue_bounds<'a>(&'a self, layout: &mut ChildWindowLayout<'a>, bounds: RECT) {
        if let Some(window) = &self.window {
            if self.bounds.get() != Some(bounds) || !layout.is_empty() {
                if self.projected.is_none() {
                    layout.show(window.window.0, HWND_TOP, bounds);
                }
                layout.foreground = Some((self, bounds));
            }
        }
    }

    pub fn present(&mut self, frame: PreparedForeground) -> Result<()> {
        self.publish(Some(frame), false)
    }

    pub fn present_slots<'a>(
        &mut self,
        frame: Option<PreparedForeground>,
        keep_foreground: bool,
        slots: impl IntoIterator<Item = (&'a NativeControl, RECT, RECT)>,
    ) -> Result<()> {
        let Some(scene) = self.projected.as_mut() else {
            return Err(Error::from_hresult(E_FAIL));
        };
        let mut changed = scene.update(&self.device, &self.immediate, &self.visual, slots)?;
        if frame.is_none() && !keep_foreground && self.buffer.take().is_some() {
            unsafe { self.visual.SetContent(None)? };
            self.bounds.set(None);
            changed = true;
        }
        let bounds = self.bounds.get();
        if scene.foreground_bounds != bounds {
            if let Some(bounds) = bounds {
                unsafe {
                    self.visual.SetOffsetX2(bounds.left as f32)?;
                    self.visual.SetOffsetY2(bounds.top as f32)?;
                }
            }
            scene.foreground_bounds = bounds;
            changed = true;
        }
        self.publish(frame, changed)
    }

    fn publish(&mut self, frame: Option<PreparedForeground>, mut changed: bool) -> Result<()> {
        if let Some(frame) = frame.as_ref() {
            debug_assert_eq!(self.bounds.get(), Some(frame.bounds));
            let buffer = self
                .buffer
                .as_ref()
                .ok_or_else(|| Error::from_hresult(E_FAIL))?;
            if buffer.needs_commit {
                unsafe { self.visual.SetContent(&buffer.surface)? };
                changed = true;
            }
        }
        if changed {
            unsafe { self.device.Commit()? };
            if let Some(buffer) = self.buffer.as_mut() {
                buffer.needs_commit = false;
            }
        } else if !unsafe { self.device.CheckDeviceState()? }.as_bool() {
            return Err(Error::new(
                E_FAIL,
                "The native foreground device is no longer valid",
            ));
        }
        if let Some(frame) = frame {
            self.presented = Some(frame.key);
        }
        Ok(())
    }

    pub fn hide(&mut self) -> Result<()> {
        self.bounds.set(None);
        self.buffer = None;
        let Some(window) = self.window.take() else {
            return Ok(());
        };
        unsafe {
            self.visual.SetContent(None)?;
            if let Some(scene) = self.projected.as_mut() {
                scene.root.RemoveAllVisuals()?;
                scene.controls.clear();
                scene.color = None;
                scene.window_bounds.set(RECT::default());
                scene.foreground_bounds = None;
            }
            window.target.SetRoot(None)?;
            self.device.Commit()?;
        }
        Ok(())
    }

    pub fn hwnd(&self) -> Option<HWND> {
        self.window.as_ref().map(|window| window.window.0)
    }

    #[cfg(test)]
    pub(crate) fn needs_commit(&self) -> bool {
        self.buffer
            .as_ref()
            .is_some_and(|buffer| buffer.needs_commit)
    }

    pub fn wait_for_commit(&self) -> Result<()> {
        unsafe { self.device.WaitForCommitCompletion() }
    }
}

impl Drop for CompositionForeground {
    fn drop(&mut self) {
        let _ = self.hide();
    }
}

struct ProjectedScene {
    root: IDCompositionVisual,
    controls: Vec<ProjectedControl>,
    color: Option<(u32, IDCompositionSurface)>,
    capacity: RECT,
    window_bounds: Cell<RECT>,
    foreground_bounds: Option<RECT>,
}

impl ProjectedScene {
    fn update<'a>(
        &mut self,
        device: &IDCompositionDevice,
        immediate: &ID3D11DeviceContext,
        foreground: &IDCompositionVisual,
        slots: impl IntoIterator<Item = (&'a NativeControl, RECT, RECT)>,
    ) -> Result<bool> {
        let ordered: Vec<_> = slots
            .into_iter()
            .filter(|(_, _, clip)| has_area(clip))
            .collect();
        let projected: Vec<_> = ordered
            .iter()
            .enumerate()
            .filter_map(|(index, &(control, bounds, clip))| {
                control.projected.then(|| {
                    let windows_above = ordered[index + 1..]
                        .iter()
                        .filter_map(|(window, _, clip)| (!window.projected).then_some(*clip));
                    (control, bounds, subtract_window_clips(clip, windows_above))
                })
            })
            .collect();
        let mut changed = false;
        if projected
            .iter()
            .any(|(control, _, _)| control.scroll_bar.is_some())
        {
            let color = unsafe { GetSysColor(COLOR_WINDOW) };
            if self
                .color
                .as_ref()
                .is_none_or(|(previous, _)| *previous != color)
            {
                let surface = match self.color.take() {
                    Some((_, surface)) => surface,
                    None => unsafe {
                        device.CreateSurface(
                            1,
                            1,
                            DXGI_FORMAT_B8G8R8A8_UNORM,
                            DXGI_ALPHA_MODE_PREMULTIPLIED,
                        )?
                    },
                };
                let bgra = [(color >> 16) as u8, (color >> 8) as u8, color as u8, 255];
                upload_pixels(immediate, &surface, (1, 1), &bgra, 4)?;
                self.color = Some((color, surface));
                changed = true;
            }
        }
        if !self
            .controls
            .iter()
            .map(|item| item.hwnd)
            .eq(projected.iter().map(|(control, _, _)| control.hwnd()))
        {
            let mut previous = std::mem::take(&mut self.controls);
            unsafe { self.root.RemoveAllVisuals()? };
            for &(control, _, _) in &projected {
                let projection = match previous.iter().position(|item| item.hwnd == control.hwnd())
                {
                    Some(index) => previous.swap_remove(index),
                    None => ProjectedControl::new(device, control)?,
                };
                // With a null reference, insertAbove=false adds a topmost child.
                unsafe { self.root.AddVisual(&projection.group, false, None)? };
                self.controls.push(projection);
            }
            unsafe { self.root.AddVisual(foreground, false, None)? };
            changed = true;
        }
        for (projection, (control, bounds, clips)) in self.controls.iter_mut().zip(projected) {
            changed |= projection.place(
                device,
                bounds,
                clips,
                control.body_bounds(bounds).right - bounds.left,
                self.color.as_ref().map(|(_, surface)| surface),
            )?;
        }
        Ok(changed)
    }
}

fn has_area(rect: &RECT) -> bool {
    rect.left < rect.right && rect.top < rect.bottom
}

fn subtract_window_clips(clip: RECT, covers: impl Iterator<Item = RECT>) -> Vec<RECT> {
    let mut visible = vec![clip];
    for cover in covers {
        visible = visible
            .into_iter()
            .flat_map(|rect| {
                let cut = RECT {
                    left: rect.left.max(cover.left),
                    top: rect.top.max(cover.top),
                    right: rect.right.min(cover.right),
                    bottom: rect.bottom.min(cover.bottom),
                };
                if !has_area(&cut) {
                    return [rect, RECT::default(), RECT::default(), RECT::default()];
                }
                [
                    RECT {
                        bottom: cut.top,
                        ..rect
                    },
                    RECT {
                        top: cut.bottom,
                        ..rect
                    },
                    RECT {
                        top: cut.top,
                        bottom: cut.bottom,
                        right: cut.left,
                        ..rect
                    },
                    RECT {
                        top: cut.top,
                        bottom: cut.bottom,
                        left: cut.right,
                        ..rect
                    },
                ]
            })
            .filter(has_area)
            .collect();
    }
    visible
}

struct ProjectedControl {
    hwnd: HWND,
    group: IDCompositionVisual,
    body: IUnknown,
    scroll_bar: Option<IUnknown>,
    fragments: Vec<ProjectedFragment>,
    geometry: Option<(RECT, Vec<RECT>, i32)>,
}

impl ProjectedControl {
    fn new(device: &IDCompositionDevice, control: &NativeControl) -> Result<Self> {
        let hwnd = control.hwnd();
        unsafe {
            Ok(Self {
                hwnd,
                group: device.CreateVisual()?,
                body: device.CreateSurfaceFromHwnd(hwnd)?,
                scroll_bar: control
                    .scroll_bar()
                    .map(|bar| device.CreateSurfaceFromHwnd(bar))
                    .transpose()?,
                fragments: Vec::new(),
                geometry: None,
            })
        }
    }

    fn place(
        &mut self,
        device: &IDCompositionDevice,
        bounds: RECT,
        clips: Vec<RECT>,
        body_width: i32,
        background: Option<&IDCompositionSurface>,
    ) -> Result<bool> {
        let geometry = (bounds, clips, body_width);
        if self.geometry.as_ref() == Some(&geometry) {
            return Ok(false);
        }
        unsafe {
            self.group.SetOffsetX2(bounds.left as f32)?;
            self.group.SetOffsetY2(bounds.top as f32)?;
            // Each fragment shares the same layered HWND content. A higher,
            // opaque child HWND covers its area in the scene.
            while self.fragments.len() > geometry.1.len() {
                let fragment = self.fragments.pop().unwrap();
                self.group.RemoveVisual(&fragment.group)?;
            }
            for _ in self.fragments.len()..geometry.1.len() {
                let fragment = ProjectedFragment::new(
                    device,
                    &self.body,
                    self.scroll_bar.as_ref(),
                    background,
                )?;
                self.group.AddVisual(&fragment.group, true, None)?;
                self.fragments.push(fragment);
            }
            for (fragment, &clip) in self.fragments.iter().zip(&geometry.1) {
                fragment.place(bounds, clip, body_width)?;
            }
        }
        self.geometry = Some(geometry);
        Ok(true)
    }
}

struct ProjectedFragment {
    group: IDCompositionVisual,
    body: IDCompositionVisual,
    editor: Option<EditorProjection>,
}

struct EditorProjection {
    background: IDCompositionScaleTransform,
    scroll_bar: IDCompositionVisual,
}

impl ProjectedFragment {
    fn new(
        device: &IDCompositionDevice,
        body_source: &IUnknown,
        scroll_bar: Option<&IUnknown>,
        background: Option<&IDCompositionSurface>,
    ) -> Result<Self> {
        unsafe {
            let group = device.CreateVisual()?;
            let body = device.CreateVisual()?;
            body.SetContent(body_source)?;
            let editor = if let Some(bar) = scroll_bar {
                let fill = device.CreateVisual()?;
                let scale = device.CreateScaleTransform()?;
                fill.SetContent(background.ok_or_else(|| Error::from_hresult(E_FAIL))?)?;
                fill.SetTransform(&scale)?;
                group.AddVisual(&fill, true, None)?;
                let scroll_bar = device.CreateVisual()?;
                scroll_bar.SetContent(bar)?;
                group.AddVisual(&body, true, &fill)?;
                group.AddVisual(&scroll_bar, true, &body)?;
                Some(EditorProjection {
                    background: scale,
                    scroll_bar,
                })
            } else {
                group.AddVisual(&body, true, None)?;
                None
            };
            Ok(Self {
                group,
                body,
                editor,
            })
        }
    }

    fn place(&self, bounds: RECT, clip: RECT, body_width: i32) -> Result<()> {
        let width = (bounds.right - bounds.left) as f32;
        let height = (bounds.bottom - bounds.top) as f32;
        unsafe {
            self.group.SetClip2(&D2D_RECT_F {
                left: (clip.left - bounds.left) as f32,
                top: (clip.top - bounds.top) as f32,
                right: (clip.right - bounds.left) as f32,
                bottom: (clip.bottom - bounds.top) as f32,
            })?;
            if let Some(editor) = &self.editor {
                // Keep newly exposed pixels opaque while USER32 repaints the control.
                editor.background.SetScaleX2(width)?;
                editor.background.SetScaleY2(height)?;
                self.body.SetClip2(&D2D_RECT_F {
                    left: 0.0,
                    top: 0.0,
                    right: body_width as f32,
                    bottom: height,
                })?;
                editor.scroll_bar.SetOffsetX2(body_width as f32)?;
            }
        }
        Ok(())
    }
}

fn upload_pixels(
    immediate: &ID3D11DeviceContext,
    surface: &IDCompositionSurface,
    (width, height): (i32, i32),
    bytes: &[u8],
    stride: usize,
) -> Result<()> {
    unsafe {
        let mut offset = POINT::default();
        let dxgi = surface.BeginDraw::<IDXGISurface>(None, &mut offset)?;
        let upload = dxgi.cast::<ID3D11Texture2D>().map(|texture| {
            let area = D3D11_BOX {
                left: offset.x as u32,
                top: offset.y as u32,
                front: 0,
                right: (offset.x + width) as u32,
                bottom: (offset.y + height) as u32,
                back: 1,
            };
            immediate.UpdateSubresource(
                &texture,
                0,
                Some(&area),
                bytes.as_ptr().cast(),
                stride as u32,
                0,
            );
        });
        let end = surface.EndDraw();
        upload?;
        end
    }
}

fn painted_bounds(bytes: &[u8], stride: usize, (width, height): (i32, i32)) -> Option<RECT> {
    let mut bounds = RECT {
        left: width,
        top: height,
        right: 0,
        bottom: 0,
    };
    for y in 0..height {
        let offset = y as usize * stride;
        let mut row = bytes[offset..offset + width as usize * 4].chunks_exact(4);
        let Some(left) = row.position(|pixel| pixel[3] != 0) else {
            continue;
        };
        let right = match row.rev().position(|pixel| pixel[3] != 0) {
            Some(from_end) => width - from_end as i32,
            None => left as i32 + 1,
        };
        bounds.left = bounds.left.min(left as i32);
        bounds.right = bounds.right.max(right);
        bounds.top = bounds.top.min(y);
        bounds.bottom = y + 1;
    }
    (bounds.top < bounds.bottom).then_some(bounds)
}

#[derive(Clone, Copy)]
pub enum ControlType {
    Editor,
    Button,
    WebViewHost,
}

/// A child window whose original size is independent of the visible region.
pub struct NativeControl {
    window: ControlWindow,
    scroll_bar: Option<ControlWindow>,
    label: Option<ChildWindow>,
    projected: bool,
    thread: PhantomData<Rc<()>>,
}

struct ControlWindow {
    window: ChildWindow,
    bounds: Cell<Option<RECT>>,
    clip: Cell<Option<RECT>>,
}

impl NativeControl {
    pub fn new(parent: HWND, kind: ControlType, text: &str, layered: bool) -> Result<Self> {
        Self::create(parent, kind, text, layered, false)
    }

    pub fn new_projected(parent: HWND, kind: ControlType, text: &str) -> Result<Self> {
        let projected = !matches!(kind, ControlType::WebViewHost);
        Self::create(parent, kind, text, projected, projected)
    }

    fn create(
        parent: HWND,
        kind: ControlType,
        text: &str,
        layered: bool,
        projected: bool,
    ) -> Result<Self> {
        let (class, style) = match kind {
            ControlType::Editor => {
                let mut style = WINDOW_STYLE((ES_MULTILINE | ES_AUTOVSCROLL) as u32);
                if !projected {
                    style |= WS_BORDER | WS_VSCROLL;
                }
                (w!("EDIT"), style)
            }
            ControlType::Button => (w!("BUTTON"), WINDOW_STYLE(0)),
            ControlType::WebViewHost => (w!("STATIC"), WS_CLIPCHILDREN),
        };
        let text = wide(text)?;
        let window = ControlWindow::new(
            parent,
            class,
            PCWSTR(text.as_ptr()),
            style | WS_TABSTOP,
            layered,
            projected,
        )?;
        let scroll_bar = (projected && matches!(kind, ControlType::Editor))
            .then(|| {
                ControlWindow::new(
                    parent,
                    w!("SCROLLBAR"),
                    w!(""),
                    WINDOW_STYLE(SBS_VERT as u32),
                    true,
                    true,
                )
            })
            .transpose()?;
        Ok(Self {
            window,
            scroll_bar,
            label: None,
            projected,
            thread: PhantomData,
        })
    }

    pub fn hwnd(&self) -> HWND {
        self.window.window.0
    }

    pub fn is_projected(&self) -> bool {
        self.projected
    }

    pub(super) fn scroll_bar(&self) -> Option<HWND> {
        self.scroll_bar.as_ref().map(|bar| bar.window.0)
    }

    fn body_bounds(&self, bounds: RECT) -> RECT {
        let Some(bar) = self.scroll_bar() else {
            return bounds;
        };
        let dpi = unsafe { GetDpiForWindow(bar) };
        let metric =
            unsafe { GetSystemMetricsForDpi(SM_CXVSCROLL, if dpi == 0 { 96 } else { dpi }) };
        let width = metric.clamp(0, (bounds.right - bounds.left - 1).max(0));
        RECT {
            right: bounds.right - width,
            ..bounds
        }
    }

    pub fn owns_window(&self, hwnd: HWND) -> bool {
        self.hwnd() == hwnd
            || self.scroll_bar() == Some(hwnd)
            || self.label.as_ref().is_some_and(|label| label.0 == hwnd)
    }

    pub fn set_accessible_name(&mut self, name: &str) -> Result<()> {
        let name = wide(name)?;
        unsafe {
            if let Some(label) = &self.label {
                return SetWindowTextW(label.0, PCWSTR(name.as_ptr()));
            }
            self.label = Some(ChildWindow(CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                w!("STATIC"),
                PCWSTR(name.as_ptr()),
                WS_CHILD,
                0,
                0,
                0,
                0,
                Some(GetParent(self.hwnd())?),
                None,
                Some(GetModuleHandleW(None)?.into()),
                None,
            )?));
        }
        Ok(())
    }

    pub fn set_text(&self, text: &str) -> Result<()> {
        let title = wide(text)?;
        unsafe { SetWindowTextW(self.hwnd(), PCWSTR(title.as_ptr())) }
    }

    pub fn focus(&self) -> bool {
        if !unsafe { IsWindowVisible(self.hwnd()) }.as_bool() {
            return false;
        }
        let _ = unsafe { SetFocus(Some(self.hwnd())) };
        unsafe { GetFocus() == self.hwnd() }
    }

    pub fn place(&self, bounds: RECT, visible: RECT) -> Result<()> {
        let mut layout = ChildWindowLayout::default();
        self.queue(&mut layout, bounds, visible)?;
        layout.apply()
    }

    pub fn queue<'a>(
        &'a self,
        layout: &mut ChildWindowLayout<'a>,
        bounds: RECT,
        visible: RECT,
    ) -> Result<()> {
        self.queue_with_order(layout, bounds, visible, false)
    }

    pub fn queue_with_order<'a>(
        &'a self,
        layout: &mut ChildWindowLayout<'a>,
        bounds: RECT,
        visible: RECT,
        synchronize_order: bool,
    ) -> Result<()> {
        if visible.left >= visible.right || visible.top >= visible.bottom {
            self.hide();
            return Ok(());
        }
        if visible.left < bounds.left
            || visible.top < bounds.top
            || visible.right > bounds.right
            || visible.bottom > bounds.bottom
            || bounds.right.checked_sub(bounds.left).is_none()
            || bounds.bottom.checked_sub(bounds.top).is_none()
        {
            return Err(Error::from_hresult(E_INVALIDARG));
        }
        if let Some(bar) = &self.scroll_bar {
            let body = self.body_bounds(bounds);
            bar.queue(
                layout,
                RECT {
                    left: body.right,
                    ..bounds
                },
                visible,
                None,
                synchronize_order,
            );
            self.window.queue(
                layout,
                body,
                visible,
                self.label.as_ref(),
                synchronize_order,
            );
        } else {
            self.window.queue(
                layout,
                bounds,
                visible,
                self.label.as_ref(),
                synchronize_order,
            );
        }
        Ok(())
    }

    pub fn hide(&self) {
        self.window.hide();
        if let Some(bar) = &self.scroll_bar {
            bar.hide();
        }
    }
}

impl ControlWindow {
    fn new(
        parent: HWND,
        class: PCWSTR,
        title: PCWSTR,
        style: WINDOW_STYLE,
        layered: bool,
        projected: bool,
    ) -> Result<Self> {
        unsafe {
            let module = GetModuleHandleW(None)?;
            let window = ChildWindow(CreateWindowExW(
                if layered {
                    WS_EX_LAYERED
                } else {
                    WINDOW_EX_STYLE::default()
                },
                class,
                title,
                WS_CHILD | style,
                0,
                0,
                0,
                0,
                Some(parent),
                None,
                Some(module.into()),
                None,
            )?);
            if layered {
                // Alpha 1 keeps the real window in hit testing. The projection
                // reads the undimmed redirection surface.
                SetLayeredWindowAttributes(
                    window.0,
                    Default::default(),
                    if projected { 1 } else { 255 },
                    LWA_ALPHA,
                )?;
            }
            Ok(Self {
                window,
                bounds: Cell::new(None),
                clip: Cell::new(None),
            })
        }
    }

    fn queue<'a>(
        &'a self,
        layout: &mut ChildWindowLayout<'a>,
        bounds: RECT,
        clip: RECT,
        label: Option<&ChildWindow>,
        synchronize_order: bool,
    ) {
        let hwnd = self.window.0;
        let visible = RECT {
            left: clip.left.max(bounds.left),
            top: clip.top.max(bounds.top),
            right: clip.right.min(bounds.right),
            bottom: clip.bottom.min(bounds.bottom),
        };
        if visible.left >= visible.right || visible.top >= visible.bottom {
            self.hide();
            return;
        }
        // The HWND already clips to its own extent. Updating a full-size region
        // would issue a separate window-position change before the layout batch.
        let clip = (visible != bounds).then_some(RECT {
            left: visible.left - bounds.left,
            top: visible.top - bounds.top,
            right: visible.right - bounds.left,
            bottom: visible.bottom - bounds.top,
        });
        let previous = self.bounds.get();
        let clip_changed = self.clip.get() != clip;
        let insert_after = label.map_or(HWND_TOP, |label| label.0);
        if let Some(label) = label {
            // A standard EDIT takes its accessible name from the preceding STATIC.
            if synchronize_order || unsafe { GetWindow(hwnd, GW_HWNDPREV) }.ok() != Some(label.0) {
                layout.raise_label(label.0);
            }
        }
        if previous == Some(bounds) && !clip_changed {
            if synchronize_order {
                layout.raise(hwnd, insert_after);
            }
            return;
        }
        let size_changed = previous.is_none_or(|old| {
            old.right - old.left != bounds.right - bounds.left
                || old.bottom - old.top != bounds.bottom - bounds.top
        });
        layout.show(hwnd, insert_after, bounds);
        layout.controls.push(ControlPlacement {
            control: self,
            bounds,
            clip,
            clip_changed,
            size_changed,
        });
    }

    fn set_clip(&self, clip: Option<RECT>) -> Result<()> {
        unsafe {
            let region =
                clip.map(|rect| CreateRectRgn(rect.left, rect.top, rect.right, rect.bottom));
            if region.is_some_and(|region| region.is_invalid()) {
                return Err(Error::from_thread());
            }
            if SetWindowRgn(self.window.0, region, false) == 0 {
                let error = Error::from_thread();
                if let Some(region) = region {
                    let _ = DeleteObject(region.into());
                }
                return Err(error);
            }
        }
        self.clip.set(clip);
        Ok(())
    }

    fn repaint(&self) -> Result<()> {
        // USER32 may leave newly exposed pixels in a layered surface unpainted.
        unsafe {
            RedrawWindow(
                Some(self.window.0),
                None,
                None,
                RDW_INVALIDATE | RDW_ERASE | RDW_FRAME | RDW_UPDATENOW,
            )
            .ok()
        }
    }

    fn hide(&self) {
        self.bounds.set(None);
        let _ = unsafe { ShowWindow(self.window.0, SW_HIDE) };
    }
}

fn wide(text: &str) -> Result<Vec<u16>> {
    if text.contains('\0') {
        return Err(Error::from_hresult(E_INVALIDARG));
    }
    Ok(text.encode_utf16().chain([0]).collect())
}
