---
name: react-bits
description: Add animated React Bits components (text effects, backgrounds, interactive effects) to LicenseHub. Use when asked for animated text, hero backgrounds, hover/cursor effects or "React Bits".
---

# React Bits in LicenseHub

React Bits (https://reactbits.dev, official repo DavidHDev/react-bits, MIT + Commons Clause) is a copy-source library: components are copied into `src/components/reactbits/`, not imported from a package.

## Install a component
Always use the TypeScript + Tailwind variant:

    npx shadcn@latest add "@react-bits/<Name>-TS-TW"

`components.json` already maps the `@react-bits` registry. The CLI writes to `src/components/` (or `ui` alias); move the file into `src/components/reactbits/` and fix imports. Some components pull in `motion`, `gsap`, `three`, `ogl` etc. — check the registry JSON (`https://reactbits.dev/r/<Name>-TS-TW.json`) for `dependencies` first and avoid heavy ones (three/ogl WebGL backgrounds) unless justified.
With the project MCP server (`shadcn`, in `.mcp.json`) you can also search the `@react-bits` registry directly.

## Rules
- Read `AGENTS.md` and `node_modules/next/dist/docs/` first — this Next.js version has breaking changes.
- Components are client components (`'use client'`); keep them leaf-level so server pages stay server components.
- Use LicenseHub tokens from `src/app/globals.css` (brand spectrum, `--action`, `--dark-*`) for colours; never hardcode new colours.
- Respect `prefers-reduced-motion`; no effects on checkout, basket, admin or auth forms.
- Good fits: `ShinyText`/`SplitText`/`GradientText` for hero headings, subtle backgrounds on dark bands (`src/components/home/`), `SpotlightCard` for trust cards. Poor fits: anything on prices, licence keys or forms.
- After adding: `npx tsc --noEmit`, `npm run lint`, and view the page in the dev server.
