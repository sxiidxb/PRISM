# Publishing the site

`main` holds the source. GitHub Pages **does not** read `site/` — it publishes
the `gh-pages` branch, whose root is a copy of `site/`.

That split is why the live page once showed the repository README: Pages had
been left pointed at `main` / (repo root), so Jekyll built `README.md` into the
homepage.

## After changing anything in `site/`

```sh
git add site
git commit -m "Update the site"
git push origin main
node scripts/publish-site.mjs
```

`scripts/publish-site.mjs` rebuilds the `gh-pages` branch from `site/` and
pushes it. Nothing else in the repository is published, so no internals, data
or `.env` can leak through Pages.

## Do not

- Edit `gh-pages` by hand. It is generated output and the next publish
  overwrites it.
- Add a `CNAME` file at the repository root. That is what redirected the domain
  to the repo root and made Jekyll publish the README. The domain belongs in
  `site/CNAME`.
- Commit `data/` or `.env`. Neither is published, but neither belongs in git.
