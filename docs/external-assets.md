# External assets and licences

This demo deliberately uses very few third-party assets. Everything else is original work
created for this project.

| Asset | Source | Licence | Where it is used |
| --- | --- | --- | --- |
| Lucide icons (`lucide-react` 1.61.0) | https://lucide.dev, npm package `lucide-react` | ISC (see the package `LICENSE`) | All icons: header, cards, category tiles, notices, hero accents |
| IBM Plex Sans, IBM Plex Mono | https://github.com/IBM/plex, loaded via `next/font/google` (self-hosted at build time) | SIL Open Font License 1.1 (IBM `LICENSE.txt`) | Body and headings (Sans); the demo strip (Mono) |

## Original artwork (no third-party licence involved)

| Item | Where | Notes |
| --- | --- | --- |
| Marketplace card artwork (`ProductArtwork`) | `src/components/catalogue/ProductArtwork.tsx` | Per-brand SVG scenes (Windows, Office, Adobe, Autodesk, JetBrains, security, server) in each brand's colour language, with typographic monograms (Ps, Ai, IJ...). Not official logos. Authorised real logos or key art go in via `product.image`, recorded here first. |
| 3D product boxes (`ProductBox3D`) | `src/components/catalogue/ProductBox3D.tsx`, `src/lib/catalogue/boxArt.ts`, `src/components/brand/LicenseHubMark.tsx` | CSS-3D boxes whose artwork is derived from each product's own data. Colours and monograms (Ps, IJ...) are original, not official publisher logos. The LicenseHub mark is the header logo, printed on each front face's top-right. An authorised `product.image` replaces the glyph. |
| Publisher logos (`BrandStrip`) | `public/publishers/<slug>.svg`, `src/lib/publisherLogos.ts` | adobe.svg (simple-icons 13.21.0), autodesk.svg, jetbrains.svg, mcafee.svg (simple-icons 14.15.0), from https://github.com/simple-icons/simple-icons via cdn.jsdelivr.net, files CC0 1.0. They are trademarks of their owners: use is at LicenseHub's own responsibility, no reseller status implied. Single-colour; drawn as a mask in the name's colour. microsoft.svg is not available in simple-icons and still needs supplying. mcafee.svg is unused until a McAfee publisher exists. |
| Publisher wordmarks, full-colour (`BrandStrip`) | `public/publishers/{adobe,autodesk,microsoft,mcafee,norton}.png` | Client-supplied (`testtest/logos`, originals untouched; copies trimmed and downscaled to 640px). Company wordmarks, not product logos. Shown on a white chip and take priority over a same-slug .svg. norton and mcafee show once such a publisher exists. Permission/licence still to be recorded by the client. |
| Product visuals (`ProductVisual`) | `src/components/catalogue/ProductVisual.tsx` | SVG scenes per category, drawn from design tokens. Not based on any real product. |
| Hero artwork (`HeroVisual`) | `src/components/catalogue/HeroVisual.tsx` | Software boxes, a licence document and price/licence-type labels. Original SVG/HTML; the key row is an abstract placeholder. |
| Interface fragments (`FinderVisual`) | `src/components/catalogue/FinderVisual.tsx` | Decorative filter and result fragments for the dark section. Not a screenshot. |
| Category artwork palettes | `src/app/globals.css` (`[data-cat]` rules) | Gradient and grid colours per category. |
| Publisher wordmarks (`PublisherWordmark`) | `src/components/catalogue/PublisherWordmark.tsx` | Typographic only; not logos. |
| Logo mark in the header | `src/components/layout/SiteHeader.tsx` | A Lucide key icon on a solid square. Placeholder identity. |

## Not used

No photographs, stock imagery (Unsplash, Pexels), unDraw illustrations or any third-party
product or publisher logos. If they are added later, record the asset name, source URL,
licence and usage here first. Client-supplied assets must be listed with the permission
received.
