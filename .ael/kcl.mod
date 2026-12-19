[package]
name = "liminalia"
edition = "v0.13.3"
version = "0.1.0"

[dependencies]
ael = { path = ".gen/ael" }
packs = { path = ".gen/packs" }

[ael]
ignore = [
    "**/*.d.ts", "**/dist/**", "**/out/**", "**/fixtures/**", "**/coverage/**",
    "site/public/**", "site/.astro/**", "site/.wrangler/**", "**/node_modules/**",
    "vitest.config.ts", "packages/web/vite.config.ts"
]
