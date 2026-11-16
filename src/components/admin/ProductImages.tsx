"use client";

import { useState, type ChangeEvent, type FormEvent } from "react";
import { Badge } from "./ui";
import { call, Check, ConfirmAction, QuietButton, SaveMessage, SelectInput, SubmitButton, TextInput, useSaver } from "./FormKit";

export interface ImageRow {
  localPath: string | null;
  hostedPath: string | null;
  sourceUrl: string | null;
  alt: string | null;
  role: string | null;
  rights: "authorized" | "unverified";
  rightsRef: string | null;
}

const MAX_BYTES = 2 * 1024 * 1024;
const ACCEPT = "image/png,image/jpeg,image/webp";

/** File -> base64 without the data: prefix. */
const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

/**
 * Upload, rights record, main image and removal for one product. The server decides everything that matters (file type from the bytes, size,
 * permissions, the audit record); this only collects input. An upload is "unverified" and is not shown on the storefront until its rights are
 * recorded by someone with the approval permission.
 */
export function ProductImages({ productId, images, canWrite, canApprove }: { productId: string; images: ImageRow[]; canWrite: boolean; canApprove: boolean }) {
  const { state, run, busy } = useSaver();
  const [fileError, setFileError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const url = `/api/admin/products/${productId}/images`;

  function pick(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] ?? null;
    setFileError(null);
    if (f && f.size > MAX_BYTES) {
      setFileError("That file is larger than 2 MB.");
      setFile(null);
      e.target.value = "";
      return;
    }
    setFile(f);
  }

  async function upload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!file) return setFileError("Choose an image first.");
    const form = e.currentTarget;
    const f = new FormData(form);
    const ok = await run(async () => call(url, { method: "POST", body: {
      contentBase64: await toBase64(file),
      alt: String(f.get("alt") ?? ""),
      role: String(f.get("role") ?? "gallery"),
      rightsAuthorized: f.get("rightsAuthorized") === "on",
      rightsRef: String(f.get("rightsRef") ?? ""),
    } }), { saved: "Image uploaded." });
    if (ok) {
      form.reset();
      setFile(null);
    }
  }

  return (
    <div className="space-y-4">
      {images.length === 0 ? (
        <p className="text-[13px] text-fg-muted">No images yet. Until one is uploaded and cleared for use, the storefront shows its own artwork for this product.</p>
      ) : (
        <ul className="divide-y divide-line">
          {images.map((img, i) => (
            <li key={`${img.localPath ?? img.sourceUrl ?? "image"}-${i}`} className="flex flex-wrap items-start gap-4 py-3 first:pt-0 last:pb-0">
              {img.hostedPath ?? img.localPath ? (
                // eslint-disable-next-line @next/next/no-img-element -- small admin preview of a stored file; the storefront decides what customers see
                <img src={img.hostedPath ?? img.localPath ?? ""} alt={img.alt ?? ""} className="h-16 w-24 rounded-store-sm border border-line bg-surface-muted object-contain" />
              ) : (
                <div className="grid h-16 w-24 place-items-center rounded-store-sm border border-dashed border-line-strong text-[11px] text-fg-muted">No file</div>
              )}
              <div className="min-w-0 flex-1 text-[13px]">
                <p className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={img.rights === "authorized" ? "success" : "warning"}>{img.rights === "authorized" ? "Rights: authorized" : "Rights: unverified"}</Badge>
                  {img.role && <Badge>{img.role === "primary" ? "Main image" : "Gallery"}</Badge>}
                </p>
                <p className="mt-1 text-fg-muted">Rights record: {img.rightsRef ?? "none"}</p>
                {img.alt && <p className="mt-0.5 text-xs text-fg-subtle">Alt text: {img.alt}</p>}
                {img.sourceUrl && <p className="mt-0.5 break-all text-xs text-fg-subtle">Source: {img.sourceUrl}</p>}
                {img.rights !== "authorized" && <p className="mt-1 text-xs text-warning">Not displayed to customers until its rights are recorded.</p>}
                {canWrite && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {img.role !== "primary" && (
                      <QuietButton disabled={busy} onClick={() => void run(() => call(url, { method: "PATCH", body: { index: i, role: "primary" } }), { saved: "Main image changed." })}>Make main image</QuietButton>
                    )}
                    <RightsEditor index={i} img={img} canApprove={canApprove} url={url} />
                    <ConfirmAction label="Remove" title="Remove this image?" confirmLabel="Remove image" saved="Image removed." request={() => call(url, { method: "DELETE", body: { index: i } })}>
                      The image and its stored file are deleted. This cannot be undone; upload it again if it was a mistake.
                    </ConfirmAction>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {canWrite && (
        <form onSubmit={upload} className="space-y-3 rounded-store-sm border border-line p-3" noValidate>
          <p className="text-[13px] font-semibold">Upload an image</p>
          <div>
            <label htmlFor="image-file" className="mb-1 block text-[13px] font-medium">Image file</label>
            <input id="image-file" type="file" accept={ACCEPT} onChange={pick} className="block w-full text-[13px] file:mr-3 file:h-9 file:rounded-store-sm file:border file:border-line-strong file:bg-surface file:px-3 file:text-[13px]" aria-describedby="image-file-hint" />
            <p id="image-file-hint" className="mt-1 text-[11px] text-fg-muted">PNG, JPEG or WebP, up to 2 MB. At most 10 images per product. SVG is not accepted.</p>
            {fileError && <p role="alert" className="mt-1 text-xs text-danger">{fileError}</p>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextInput label="Alt text" name="alt" maxLength={200} hint="Describe the image for people who cannot see it." />
            <SelectInput label="Use as" name="role" defaultValue={images.length === 0 ? "primary" : "gallery"} options={[{ value: "primary", label: "Main image" }, { value: "gallery", label: "Gallery image" }]} />
          </div>
          {canApprove ? (
            <fieldset className="space-y-2 rounded-store-sm bg-surface-muted p-3">
              <legend className="px-1 text-[13px] font-semibold">Rights</legend>
              <Check name="rightsAuthorized" label="We have permission to show this image" hint="Leave unticked if you are not sure: the image is then stored but not shown to customers." />
              <TextInput label="Where the permission is recorded" name="rightsRef" maxLength={300} hint="Required when the box is ticked: a contract, an email, a licence id." />
            </fieldset>
          ) : (
            <p className="text-xs text-fg-muted">The image will be stored as unverified. Someone with the approval permission records its rights before customers can see it.</p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <SubmitButton busy={busy}>Upload image</SubmitButton>
            <SaveMessage state={state} />
          </div>
        </form>
      )}
    </div>
  );
}

function RightsEditor({ index, img, canApprove, url }: { index: number; img: ImageRow; canApprove: boolean; url: string }) {
  const [open, setOpen] = useState(false);
  const { state, run, busy } = useSaver();
  if (!canApprove) return null;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const ok = await run(() => call(url, { method: "PATCH", body: { index, rightsAuthorized: f.get("rightsAuthorized") === "on", rightsRef: String(f.get("rightsRef") ?? "") } }), { saved: "Rights recorded." });
    if (ok) setOpen(false);
  }
  if (!open) return <QuietButton onClick={() => setOpen(true)}>Edit rights</QuietButton>;
  return (
    <form onSubmit={submit} className="w-full space-y-2 rounded-store-sm bg-surface-muted p-3" noValidate>
      <Check name="rightsAuthorized" defaultChecked={img.rights === "authorized"} label="We have permission to show this image" />
      <TextInput label="Where the permission is recorded" name="rightsRef" maxLength={300} defaultValue={img.rightsRef ?? ""} />
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton busy={busy}>Save rights</SubmitButton>
        <QuietButton onClick={() => setOpen(false)}>Cancel</QuietButton>
        <SaveMessage state={state} />
      </div>
    </form>
  );
}
