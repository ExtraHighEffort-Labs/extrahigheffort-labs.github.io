# ExtraHighEffort Labs website

The [Labs home page](https://extrahigheffort-labs.github.io/) and [myBurnRate product page](https://extrahigheffort-labs.github.io/myburnrate/) are static HTML and CSS. GitHub Pages publishes the root of `main`. There is no build step.

The product page links to [GitHub Releases](https://github.com/ExtraHighEffort/myBurnRate/releases/latest) by default. When the GitHub API confirms a stable release with the expected filenames and signatures, the links point straight to the installer and wheel. The page does not run downloads. The forecast uses sample data and runs locally.

## Updating the site

- Keep the default links usable with scripts disabled. Test direct downloads, an unavailable API and an unexpected asset name.
- Check the narrow layout, keyboard navigation and the forecast at both ends of the slider.
- Use only synthetic data in product images. The myBurnRate mark, social preview and screenshots come from its [documentation assets](https://github.com/ExtraHighEffort/myBurnRate/tree/prod/docs/images).
- Keep links to the existing myBurnRate release location until the migration is complete.

Website code is licensed under [Apache 2.0](LICENSE). See [notices](NOTICE) and the [Inter license](OFL.txt).
