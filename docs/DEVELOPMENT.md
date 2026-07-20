# Consortium development

## Local workflow

Run `npm install`, then `npm run dev` for the local Vite server. Before committing, run:

```bash
npx tsc --noEmit
npm run build
```

## Assets

The browser loads production assets from `public/assets/`. These assets, including the two level GLBs and their textures, are part of the repository. The larger GLBs use Git LFS.

`Game Assets/` and `Consortium 3Ds Max/` contain local source authoring material and backups. They are intentionally excluded from Git to avoid committing temporary exports, autosaves, and non-runtime source files.

## Git conventions

Keep `main` buildable. Use named feature or fix branches for larger changes, stage only relevant files, and use focused conventional commit messages. Never commit `node_modules/`, `dist/`, local screenshots, credentials, or `.env` files.

## Release documentation

Every versioned patch must update `package.json`, both root version entries in `package-lock.json`, `CHANGELOG.md`, `docs/patch-notes/<version>.md`, and the README controls/gameplay text when behaviour changes.
