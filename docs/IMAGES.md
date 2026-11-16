# Product images

Administrators upload product images in **Admin > Products > (a product) > Media**. This is how an image becomes visible to customers.

## Storage decision

The bytes are stored in **PostgreSQL** (table `MediaFile`) and served by `GET /media/<id>`.

| Option | Verdict |
|---|---|
| Local disk / `public/` | Rejected: a serverless host (Netlify, Vercel) has no persistent disk, and it would not be backed up with the data. |
| PostgreSQL (`MediaFile`) | **Chosen.** Works on every host, needs no account or credential, is backed up, restored and replicated with everything else (`docs/OPERATIONS.md`), and is covered by the existing access control. Cost: database size, bounded by 2 MB per image and 10 images per product. |
| Object store (S3, R2, Netlify Blobs, Vercel Blob) | Better at large scale, but needs an account, credentials and a hosting decision (B6). Not needed to launch. |

Storage sits behind the `ImageStore` interface in `src/server/media/images.ts`, and products reference images by path (`/media/<id>`), never by storage location. If the catalogue ever outgrows the database, add an object-store implementation of `ImageStore` and a copy script; no admin, storefront or data change is needed.

## Rules (all enforced by the server)

* PNG, JPEG or WebP only, **detected from the file's bytes** (the declared type is ignored). SVG, GIF, HTML and anything else are refused: an SVG can carry script.
* Up to 2 MB per image, 10 images per product. Exactly one image is the main image.
* **Rights are never assumed.** An upload is stored as *unverified* and is **not shown to customers** and not served publicly. Recording that the image is authorised, and where that permission is written down (contract, email, licence id), needs the `catalogue:approve` permission, the same as activating a product. Withdrawing the authorisation does too. The rights record is mandatory for "authorised".
* `GET /media/<id>` answers 404 to the public unless a product lists that file with rights "authorized"; a signed-in administrator can always preview it (never cached). Public responses are cached for an hour so a withdrawal takes effect quickly. Served with `nosniff`, a CSP of `default-src 'none'; sandbox`, and `Cross-Origin-Resource-Policy: same-origin`.
* Removing an image deletes its file unless another product still lists it (a duplicated product shares paths).
* Every add, edit and removal is in the audit log (`product.image_add`, `product.image_edit`, `product.image_remove`) with the media id, rights and who did it; never the bytes.

## Not done (owner or later)

* Image dimensions, cropping and resizing: images are shown as uploaded (`object-fit: contain`). Ask for sensible sizes (for example 1200 px wide, WebP).
* Thumbnails: the browser downscales. If the pages become heavy, add a resize step to `put` (for example `sharp`, a new dependency).
* Cleaning up files whose product was deleted (products are not deleted today).
* What images you may use is a rights question for you and the publishers; the system only records your answer.

Tests: `src/server/repositories/adminImages.integration.ts`.
