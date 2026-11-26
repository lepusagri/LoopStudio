//! homr's `render_pdf_to_image`: every page of a PDF rendered with PDFium at 300 dpi (as
//! pypdfium2 does by default) and cropped to the paper. PDFium is loaded at runtime from the
//! library that pypdfium2 ships.

use crate::cv::BgrImage;
use anyhow::{Context, Result, bail};
use libloading::{Library, Symbol};
use std::ffi::{CString, c_char, c_int, c_void};
use std::path::Path;

type Handle = *mut c_void;

const FPDF_ANNOT: c_int = 0x01;
const FPDFBITMAP_BGR: c_int = 2;

/// Renders all pages; `dpi` 300 like homr.
pub fn render_pages(library: &Path, pdf: &Path, dpi: f64) -> Result<Vec<BgrImage>> {
    // SAFETY: PDFium's C API is called with the signatures from fpdfview.h; every handle is
    // checked and released, buffers are read within width x height x stride.
    unsafe {
        let lib =
            Library::new(library).with_context(|| format!("PDFium: {}", library.display()))?;
        let init: Symbol<unsafe extern "C" fn()> = lib.get(b"FPDF_InitLibrary")?;
        let destroy: Symbol<unsafe extern "C" fn()> = lib.get(b"FPDF_DestroyLibrary")?;
        let load: Symbol<unsafe extern "C" fn(*const c_char, *const c_char) -> Handle> =
            lib.get(b"FPDF_LoadDocument")?;
        let close_doc: Symbol<unsafe extern "C" fn(Handle)> = lib.get(b"FPDF_CloseDocument")?;
        let count: Symbol<unsafe extern "C" fn(Handle) -> c_int> = lib.get(b"FPDF_GetPageCount")?;
        let load_page: Symbol<unsafe extern "C" fn(Handle, c_int) -> Handle> =
            lib.get(b"FPDF_LoadPage")?;
        let close_page: Symbol<unsafe extern "C" fn(Handle)> = lib.get(b"FPDF_ClosePage")?;
        let width_f: Symbol<unsafe extern "C" fn(Handle) -> f32> =
            lib.get(b"FPDF_GetPageWidthF")?;
        let height_f: Symbol<unsafe extern "C" fn(Handle) -> f32> =
            lib.get(b"FPDF_GetPageHeightF")?;
        let create: Symbol<
            unsafe extern "C" fn(c_int, c_int, c_int, *mut c_void, c_int) -> Handle,
        > = lib.get(b"FPDFBitmap_CreateEx")?;
        let fill: Symbol<unsafe extern "C" fn(Handle, c_int, c_int, c_int, c_int, u32) -> c_int> =
            lib.get(b"FPDFBitmap_FillRect")?;
        let render: Symbol<
            unsafe extern "C" fn(Handle, Handle, c_int, c_int, c_int, c_int, c_int, c_int),
        > = lib.get(b"FPDF_RenderPageBitmap")?;
        let buffer: Symbol<unsafe extern "C" fn(Handle) -> *const u8> =
            lib.get(b"FPDFBitmap_GetBuffer")?;
        let stride: Symbol<unsafe extern "C" fn(Handle) -> c_int> =
            lib.get(b"FPDFBitmap_GetStride")?;
        let destroy_bitmap: Symbol<unsafe extern "C" fn(Handle)> =
            lib.get(b"FPDFBitmap_Destroy")?;

        init();
        let path = CString::new(pdf.to_string_lossy().as_bytes())?;
        let doc = load(path.as_ptr(), std::ptr::null());
        if doc.is_null() {
            destroy();
            bail!(
                "{}",
                crate::trf!(
                    "The PDF could not be read: {}",
                    "Das PDF konnte nicht gelesen werden: {}",
                    pdf.display()
                )
            );
        }
        let scale = dpi / 72.0;
        let mut pages = Vec::new();
        for index in 0..count(doc) {
            let page = load_page(doc, index);
            if page.is_null() {
                continue;
            }
            // pypdfium2: ceil(width * scale), BGR bitmap filled white, FPDF_ANNOT
            let w = (width_f(page) as f64 * scale).ceil() as c_int;
            let h = (height_f(page) as f64 * scale).ceil() as c_int;
            let bitmap = create(w, h, FPDFBITMAP_BGR, std::ptr::null_mut(), 0);
            if bitmap.is_null() {
                close_page(page);
                continue;
            }
            fill(bitmap, 0, 0, w, h, 0xFFFF_FFFF);
            render(bitmap, page, 0, 0, w, h, 0, FPDF_ANNOT);
            let (data, step) = (buffer(bitmap), stride(bitmap) as usize);
            let mut image = BgrImage::new(w as u32, h as u32);
            for y in 0..h as usize {
                let row = std::slice::from_raw_parts(data.add(y * step), w as usize * 3);
                for x in 0..w as usize {
                    // PDFium's BGR equals OpenCV's BGR order, as BgrImage stores it.
                    image.put_pixel(
                        x as u32,
                        y as u32,
                        image::Rgb([row[3 * x], row[3 * x + 1], row[3 * x + 2]]),
                    );
                }
            }
            destroy_bitmap(bitmap);
            close_page(page);
            // render_pdf_to_image writes autocrop(page) as PNG, which homr reads back
            pages.push(crate::autocrop::autocrop_with_offset(&image).0);
        }
        close_doc(doc);
        destroy();
        Ok(pages)
    }
}
