# Changelog

All notable changes to Kladde. Versions follow [Semantic Versioning](https://semver.org), commit messages
[Conventional Commits](https://www.conventionalcommits.org).
## [0.17.1](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.17.1) – 2026-12-25

### 🐛 Bug fixes

- **files:** Name Controlled folder access when a save is denied ([e9ff2bc](https://github.com/LukasDoubleU/Kladde/commit/e9ff2bc306415c2f264dfb68f1fb4e766ff501c6))
## [0.17.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.17.0) – 2026-12-22

### 🚀 Features

- **mdz:** Read and write MDZip archives in Rust ([90e21ba](https://github.com/LukasDoubleU/Kladde/commit/90e21bad261a330f148093ea632c0a09c1d7b21a))
- **mdz:** Show the images of an archive in both views ([c231264](https://github.com/LukasDoubleU/Kladde/commit/c23126436084921b564392e8692130687932f635))
- **mdz:** Open, edit and save MDZip archives in a text tab ([cef9adb](https://github.com/LukasDoubleU/Kladde/commit/cef9adb9e110837530296610f4331033f955da52))

### 🐛 Bug fixes

- **mdz:** Show an image again that another program replaced ([ec21295](https://github.com/LukasDoubleU/Kladde/commit/ec21295228a4e6b08ec7cb69431dbc44897efabc))
- **session:** Try a failed backup or session save again without another edit ([914e269](https://github.com/LukasDoubleU/Kladde/commit/914e26976aef46eee72c4f75c8a5f67d015dcc94))
- **deps:** Update dependencies and clear the open advisories ([c7c66ca](https://github.com/LukasDoubleU/Kladde/commit/c7c66ca8bc134da195900d2f98f78e80e1bbcaa9))

### 📚 Documentation

- **mdz:** Describe MDZip archives and the choice of mdzip-core ([12f2f1f](https://github.com/LukasDoubleU/Kladde/commit/12f2f1fd84631066a9af8f0bf06f0ef09b4cb647))

### 🧪 Tests

- **mdz:** Cover archives end to end ([b5038e9](https://github.com/LukasDoubleU/Kladde/commit/b5038e9f24fff82dc1b1bd163d30af033badd69d))
- **windows:** Tell typing that never arrived from a missing backup ([85c03fb](https://github.com/LukasDoubleU/Kladde/commit/85c03fb191349777ab961606d4ef891e5389f87d))
## [0.16.1](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.16.1) – 2026-12-15

### 🐛 Bug fixes

- **preview:** Use the width better and set lines closer ([c4c59fc](https://github.com/LukasDoubleU/Kladde/commit/c4c59fc69626d28c5d5bf79fce16ca79102889cf))
## [0.16.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.16.0) – 2026-12-15

### 🚀 Features

- **ui:** Move a tab into a new window ([afd769c](https://github.com/LukasDoubleU/Kladde/commit/afd769cd1d59611aa78c6c8ab189680bd4407113))

### 🐛 Bug fixes

- **preview:** Keep the scroll position of the preview-only view per tab ([d812068](https://github.com/LukasDoubleU/Kladde/commit/d8120689564445236bf8bf979c84bca88fd0368d))
- **ui:** Keep a tab drag alive over the document viewer ([e5a30f9](https://github.com/LukasDoubleU/Kladde/commit/e5a30f9838ada90c86c82f27c69c16098f576e3f))
- **windows:** Keep the backups of a window that went away on its own ([9f7cb16](https://github.com/LukasDoubleU/Kladde/commit/9f7cb16c36c58f885d3f02f9a39f86fd78cccead))

### 📚 Documentation

- Describe several windows ([4679488](https://github.com/LukasDoubleU/Kladde/commit/46794883fbfc06988c099bab596a0009fd782bd1))

### 🧪 Tests

- **e2e:** Cover moving tabs between windows ([719ecb3](https://github.com/LukasDoubleU/Kladde/commit/719ecb330a0e594769add7d26b6aebf30848072f))
- **e2e:** Move image, document and Markdown tabs between windows ([698cf8b](https://github.com/LukasDoubleU/Kladde/commit/698cf8b5ca01609bd9faaafaa54a51e18b6e1e61))
## [0.15.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.15.0) – 2026-12-14

### 🚀 Features

- **site:** Add a one-page website for GitHub Pages ([3fd1973](https://github.com/LukasDoubleU/Kladde/commit/3fd1973b594d5f81c2374c7237ce03e56641a888))
- **site:** Open screenshots enlarged on click ([e1b21fc](https://github.com/LukasDoubleU/Kladde/commit/e1b21fc48c5b39dcb5c940d3fd2b6f2a79f49c5d))
- **ui:** Rename a file from its tab ([3200846](https://github.com/LukasDoubleU/Kladde/commit/320084679a728a125e544e76dc056b3fcf3dff94))

### 🐛 Bug fixes

- **ui:** Drop spaces around a typed file name ([6b2f1a7](https://github.com/LukasDoubleU/Kladde/commit/6b2f1a754b5a0577ccbbb478a24fe3b22a738a0d))
- **ui:** Let the next rename start while the session is written ([28b4447](https://github.com/LukasDoubleU/Kladde/commit/28b444788dc0b8e9a4aeae6adbdb2e45a5e54498))

### 📚 Documentation

- Never build or run code from outsiders ([b973ff7](https://github.com/LukasDoubleU/Kladde/commit/b973ff74494dee943181c5686b4fdf0cf07c1757))
- Say that outside pull requests are closed and issues are welcome ([d967568](https://github.com/LukasDoubleU/Kladde/commit/d9675689a76f4f79791afc9fc9cff58c374865f4))
- **readme:** Link the website ([0b8ffeb](https://github.com/LukasDoubleU/Kladde/commit/0b8ffeb02b5f16a248b28eee990989d5234e8463))
- Add a privacy policy ([4fbed7c](https://github.com/LukasDoubleU/Kladde/commit/4fbed7c8eadc633296a244243da4b633c288d290))
## [0.14.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.14.0) – 2026-12-07

### 🚀 Features

- **ui:** Show a quiet hint in an empty untitled tab ([df05a37](https://github.com/LukasDoubleU/Kladde/commit/df05a375140ded95d229eec0e481fad340e43b9a))
- **settings:** Open Markdown files without the preview pane by default ([8aa2e1f](https://github.com/LukasDoubleU/Kladde/commit/8aa2e1f03afd6544bb0b6b78650ac59d84f3633f))

### 🐛 Bug fixes

- **ui:** Say "1 line" in the status bar ([5d9fe3a](https://github.com/LukasDoubleU/Kladde/commit/5d9fe3aba853072b8f076dbb9c138727f8a37438))
- **files:** Keep the original when a save fails, and open the file a path names ([031112d](https://github.com/LukasDoubleU/Kladde/commit/031112de304286ee55b10c7fd26cb7155d275275))
- **files:** Detect UTF-16 without a BOM, and protect files that would not save the same ([324b63a](https://github.com/LukasDoubleU/Kladde/commit/324b63a95cbb7e4e0ddeaa05383847dc6726cb2e))
- **files:** Ask before a save overwrites a change on disk ([c68c408](https://github.com/LukasDoubleU/Kladde/commit/c68c4088500e9ecc21d8290f9422bdd723d962a6))
- **ui:** Say that WebView2 is missing instead of exiting silently ([6e4208a](https://github.com/LukasDoubleU/Kladde/commit/6e4208a2b328c0c9301db8fe4309a15b6729f95e))
- **large:** Open UTF-16 files of odd length read-only ([366483a](https://github.com/LukasDoubleU/Kladde/commit/366483a563951492c6b6aac384f99ad9447ab51b))
- **files:** Put the old bytes back when writing in place fails, and resolve dots in command line paths ([0201cb9](https://github.com/LukasDoubleU/Kladde/commit/0201cb9aea0c06ffd07438e48a9cf70a245b1839))
- **ui:** Show dialogs one after the other ([84b2df9](https://github.com/LukasDoubleU/Kladde/commit/84b2df90fcc292f3b136560ef59fe5b84a09db62))

### 📚 Documentation

- Add reproducible screenshots and refresh the README picture ([0a518e4](https://github.com/LukasDoubleU/Kladde/commit/0a518e4ee29fe6bfbfe08af95925a2f051ee5e58))
- **readme:** Explain Kladde to people who do not know it ([99e1136](https://github.com/LukasDoubleU/Kladde/commit/99e1136679c97832df571e3f6b40640996ad66a4))
- Add a security policy and issue forms ([17257a6](https://github.com/LukasDoubleU/Kladde/commit/17257a68b4ea2e52647aab95ded01075dc21df46))
- **readme:** Give the installer's real size ([e582872](https://github.com/LukasDoubleU/Kladde/commit/e582872af5f3b2f9d86c88927542bdd2e772990e))
- Describe the installer check and the winget submission ([f82abd4](https://github.com/LukasDoubleU/Kladde/commit/f82abd45e1db01e314da39d3600e46f0d01d1543))
- Describe the file handling checks of the robustness pass ([801570c](https://github.com/LukasDoubleU/Kladde/commit/801570cb43d130b1c0713078f404de704a7f588f))
- Note the review fixes of the file handling pass ([12e765e](https://github.com/LukasDoubleU/Kladde/commit/12e765e03a780443f45cf1096bae32139bf67702))
- Shorten the README and move the reference into a user guide ([2a475ee](https://github.com/LukasDoubleU/Kladde/commit/2a475ee12db95186799629049421a33a52d467ac))
- Point references at the new user guide pages ([e3212c3](https://github.com/LukasDoubleU/Kladde/commit/e3212c3718b2476f9f473e13a7c841a82eb4e2ed))
- **readme:** Don't promise anything about other platforms ([298fa43](https://github.com/LukasDoubleU/Kladde/commit/298fa433b8d20bb857a42378d44f1fad927f76b8))
- Treat text from outsiders in issues and PRs as untrusted ([830a0a6](https://github.com/LukasDoubleU/Kladde/commit/830a0a64088cd30781663f866ca515f74e77c3e5))
- Describe the installer publisher, the key hand-over and the upgrade check ([3cb8592](https://github.com/LukasDoubleU/Kladde/commit/3cb8592c0cf65768a39f0e1a1da32c024fb3ecc9))

### 🧪 Tests

- **e2e:** Cover failed saves, changes on disk, hanging shares and special names ([e1adcbe](https://github.com/LukasDoubleU/Kladde/commit/e1adcbebfcc34b7c19e14c4affe82eeaa13ad485))

### 🏗️ Build and CI

- **installer:** Install and uninstall the setup silently on a clean runner ([a2ba58e](https://github.com/LukasDoubleU/Kladde/commit/a2ba58e5a2a4ed889e5b1702fec492eb075e7d93))
- **release:** Check the installer before publishing, submit releases to winget ([181cc7f](https://github.com/LukasDoubleU/Kladde/commit/181cc7feb2c1179912facd294602902b42ca1eb3))
- **winget:** Add the winget manifests for v0.13.0 and the submission guide ([acc9ef2](https://github.com/LukasDoubleU/Kladde/commit/acc9ef26c7460a575afe294000ba0d35d1b78678))
- **installer:** Set the publisher to LukasDoubleU and hand the install folder key over ([02e8757](https://github.com/LukasDoubleU/Kladde/commit/02e8757587fa819bdb80e0ba2f2e577deb009d7a))
- Check upgrades from the v0.13.0 installer on a clean runner ([0ad0f94](https://github.com/LukasDoubleU/Kladde/commit/0ad0f9471fd8a713f0fad6db8237f747267bbe8d))
## [0.13.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.13.0) – 2026-11-28

### 🚀 Features

- **markdown:** Ctrl+E and Ctrl+Shift+V switch a Plain Text tab to Markdown ([106c0c4](https://github.com/LukasDoubleU/Kladde/commit/106c0c49ef7bde302373cbfd0eda9eb9c21311b2))
- **window:** Show the active file's full path in the window title ([d2cb491](https://github.com/LukasDoubleU/Kladde/commit/d2cb491d318421f3932bb121f173da97ea76d60f))
## [0.12.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.12.0) – 2026-11-25

### 🚀 Features

- **markdown:** Colored headings in Live Preview, strikethrough with one tilde ([abe120d](https://github.com/LukasDoubleU/Kladde/commit/abe120db45cd61fc4d67e0f13c0d2fe2aabbf7c3))

### 🐛 Bug fixes

- **document:** Keep a context menu open while a document renders behind it ([31d84d0](https://github.com/LukasDoubleU/Kladde/commit/31d84d07f72ac7fb0012daba9c2fdc02ef2d50a5))
- **hot-exit:** Keep a large tab's journal when its file is missing, and survive a kill inside a save ([2442db0](https://github.com/LukasDoubleU/Kladde/commit/2442db02db3426d110fe926b93dc4a8521cc4d05))
## [0.11.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.11.0) – 2026-11-24

### 🚀 Features

- **markdown:** Live Preview for Markdown tabs ([14d0baf](https://github.com/LukasDoubleU/Kladde/commit/14d0bafc37deca5e9fcb75d7687d9ac6ec963227))
- **markdown:** Math and Mermaid in Live Preview ([6bcd072](https://github.com/LukasDoubleU/Kladde/commit/6bcd0728b5dcc521405b267ea1c3f27e3554381d))

### 🐛 Bug fixes

- **markdown:** Do not stay frozen after a lost mouse release in Live Preview ([4cebc0d](https://github.com/LukasDoubleU/Kladde/commit/4cebc0d85fff5ddd95ba8efa4905878eca194a7a))
- **markdown:** Leave tables raw, keep the setext underline line, align scaled images left ([202501c](https://github.com/LukasDoubleU/Kladde/commit/202501c49c27094be177d3a67f7531e5255fe1c0))
- **markdown:** Sanitize formulas in Live Preview like the preview does ([a098492](https://github.com/LukasDoubleU/Kladde/commit/a0984924a9440e60daa1b9e1c6c9436131d4b4c2))

### 📚 Documentation

- Math and Mermaid in Live Preview ([8b76748](https://github.com/LukasDoubleU/Kladde/commit/8b7674839ad5e4d2aff987b6e78ef76ec7b13946))

### 🧪 Tests

- **e2e:** Live Preview of Markdown tabs ([ebd7265](https://github.com/LukasDoubleU/Kladde/commit/ebd72654185d6ee2c453e0327723cc11206b8667))
- **e2e:** Read the Markdown source where tests assert the raw text ([caff82d](https://github.com/LukasDoubleU/Kladde/commit/caff82d16e051e9c7b86614066a2c182f99980cc))
## [0.10.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.10.0) – 2026-11-24

### 🚀 Features

- **editor:** Detect Markdown in pasted text, name Save As files by language ([9faa403](https://github.com/LukasDoubleU/Kladde/commit/9faa40327220b287643825d037d5781de7d2dfd6))
- **editor:** Switch an empty untitled tab to Markdown on the first Markdown paste ([435b055](https://github.com/LukasDoubleU/Kladde/commit/435b055cd3cd2799c705fc00d7e32ca8b0f2cf3e))
- **files:** Move a file to the Recycle Bin and back, never deleting for good ([6468ba4](https://github.com/LukasDoubleU/Kladde/commit/6468ba4e1e56c6e684cd854bcb14d876312922d5))
- **files:** Move to Recycle Bin for a tab, with Restore ([83d5825](https://github.com/LukasDoubleU/Kladde/commit/83d58257eaaa200bc07edd7da75814b579c05a43))

### 🐛 Bug fixes

- **session:** Name a large tab in the session before its first journal ([056c6b0](https://github.com/LukasDoubleU/Kladde/commit/056c6b0bf2a92344ec009b3b8db9fc6f3a594e4d))
- **session:** Replace the session, backups and journals in one rename ([4a83f8b](https://github.com/LukasDoubleU/Kladde/commit/4a83f8ba7ccb5b8f629931d7d439bf4858abced0))
- **files:** Recognize the restored file by its real path ([ee2756f](https://github.com/LukasDoubleU/Kladde/commit/ee2756fb33c27491484f6f36cd9f51775f66ee80))

### ♻️ Refactoring

- **editor:** Split the pasted text only once in the Markdown detector ([bcb9bb3](https://github.com/LukasDoubleU/Kladde/commit/bcb9bb3ed96175b88cd34585eb6c6567f4efc625))

### 📚 Documentation

- Describe the Markdown switch on paste, notice actions and the Save As name ([29653ca](https://github.com/LukasDoubleU/Kladde/commit/29653ca3dd59aec65faca0de7eac3dae39f3826c))
- Move to Recycle Bin, how it never deletes for good, and its tests ([b70b18a](https://github.com/LukasDoubleU/Kladde/commit/b70b18a0dc96d90ab07c9066648d9c9839219d98))

### 🧪 Tests

- **e2e:** Markdown paste into a new tab, Keep Plain Text, and the Save As name ([702cdcd](https://github.com/LukasDoubleU/Kladde/commit/702cdcd834571b2e2d3d6fce5ce87ef3f8cd03d1))
- **e2e:** Show the profile, console errors and stderr when a wait times out ([d6a0ccf](https://github.com/LukasDoubleU/Kladde/commit/d6a0ccf563127b174f264989e59343b6275c427b))
- **e2e:** Crash a large file edited before the first session write ([48eb205](https://github.com/LukasDoubleU/Kladde/commit/48eb205f5d9c4a4ee691219032cbee3aa045569e))
- **e2e:** Move to the Recycle Bin, Restore and the cases around them ([47c1f13](https://github.com/LukasDoubleU/Kladde/commit/47c1f13b3cb6fdd8259f3385297bc0de75af657a))
## [0.9.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.9.0) – 2026-11-08

### 🚀 Features

- **files:** Read documents as raw bytes with a size limit ([5df4f3c](https://github.com/LukasDoubleU/Kladde/commit/5df4f3c159fd7e68d17bb7750f4464a670cbe55e))
- **ui:** Read-only viewer for Word documents ([41cd5e8](https://github.com/LukasDoubleU/Kladde/commit/41cd5e8e90993cef996198e87f7cf24a0c86f73b))
- **ui:** Cancel frame navigations and add the document no-clean test hook ([2322121](https://github.com/LukasDoubleU/Kladde/commit/232212121aab1815db0790bd0bb3d4b290bfff6c))
- **ui:** Show documents in a sandboxed frame with a policy of its own ([27ea4b0](https://github.com/LukasDoubleU/Kladde/commit/27ea4b0ac9b0ecad9b442cfda129cc2bf2428e6e))

### 🐛 Bug fixes

- **files:** Do not rewrite unchanged files, open binary files read-only ([a13624a](https://github.com/LukasDoubleU/Kladde/commit/a13624ae6e32828ff76f52d942bc9777ccf3a8a0))
- **files:** Close the gaps found in review of the read-only and no-op save work ([0cf5334](https://github.com/LukasDoubleU/Kladde/commit/0cf5334658e5b048f486575f5306840bd3421edc))
- **preview:** Keep forms and navigations from replacing the window ([d1ea8bd](https://github.com/LukasDoubleU/Kladde/commit/d1ea8bd6100929fc720b09bea350a6db0de1fb3a))
- **preview:** Close the image map and unparseable-address gaps in the navigation guard ([d61acac](https://github.com/LukasDoubleU/Kladde/commit/d61acac0a3296e02307d7decbd5358c02b89ad8b))
- **ui:** Close the leaks in the document viewer after review ([7812a01](https://github.com/LukasDoubleU/Kladde/commit/7812a01aaa071b8ffbb089f7686d62c5ac523823))
- **ui:** Make the engine's nodes in the frame and keep the place across tab switches ([6c41f2d](https://github.com/LukasDoubleU/Kladde/commit/6c41f2d113898054f71aa299c597aec7b32073e8))
- **ui:** Survive a frame that is moved, release its waiters, and settle the place once ([4be47d5](https://github.com/LukasDoubleU/Kladde/commit/4be47d5bfeea9c8051367b46d21211d2337ab8b0))

### 📚 Documentation

- Describe the Word document viewer ([ecea1e9](https://github.com/LukasDoubleU/Kladde/commit/ecea1e91b225573a2d1855cbeac09a66ebe065f8))
- Describe the document frame, its guard and the no-clean hook ([b4612dd](https://github.com/LukasDoubleU/Kladde/commit/b4612ddb99abe30c3ff5daa1dde15c0e6183d167))
- Nodes made by the frame's document, and the nested-frame gap ([d350553](https://github.com/LukasDoubleU/Kladde/commit/d350553e1cd593e6933e41e2cd397a83a7252a9b))
- Say what the frame guard adds, and which gaps only the cleaner holds ([2f7f72e](https://github.com/LukasDoubleU/Kladde/commit/2f7f72e5b797f740f3bf705836a11d3d6e30b0d7))

### 🧪 Tests

- **e2e:** Cover the document viewer ([298f156](https://github.com/LukasDoubleU/Kladde/commit/298f1563ea6009174cd9621fd443bd59b5f009c6))
- **e2e:** Read the theme.css template from disk ([e9378d3](https://github.com/LukasDoubleU/Kladde/commit/e9378d32da585000d3410a68888794e9557ba2cc))
- **e2e:** Prove the frame keeps a document from the network and bridges the page ([a53ecfb](https://github.com/LukasDoubleU/Kladde/commit/a53ecfbd35e72813887735fbe6dce7bb8a4faba9))
- **e2e:** Count the nodes the page makes and keep the frame's one known gap honest ([bec1909](https://github.com/LukasDoubleU/Kladde/commit/bec1909ebf7d16f42f640ce45c4f342444876bc8))
- **e2e:** Reorder, history buttons, quick switching, and a control that means something ([8a6197c](https://github.com/LukasDoubleU/Kladde/commit/8a6197cfb3686d89f2c06ae25ee172f3988876e0))
## [0.8.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.8.0) – 2026-11-06

### 🚀 Features

- **editor:** Open links with Ctrl+click ([5f73253](https://github.com/LukasDoubleU/Kladde/commit/5f73253cc9b89a4075810e668ce87ffbe93d9b9e))
## [0.7.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.7.0) – 2026-10-31

### 🚀 Features

- **ui:** A rosewater icon without pink ([d5b2a3e](https://github.com/LukasDoubleU/Kladde/commit/d5b2a3e9965909928f52c323110c31193c54976c))

### 🐛 Bug fixes

- **session:** Write the session before the backups it names ([1018078](https://github.com/LukasDoubleU/Kladde/commit/10180786f67cc78874e5c6ce22a7912a5371665b))
- **session:** Keep the current backup in place while a version is kept ([b059774](https://github.com/LukasDoubleU/Kladde/commit/b05977415cbd4bcc6ae488ab728ee4f9b1ec5d52))

### 🧪 Tests

- **session:** Hooks to hold back the session and backup writes ([861c186](https://github.com/LukasDoubleU/Kladde/commit/861c186d2a697f20f910f8c77d63bc9009ef6b2c))
## [0.6.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.6.0) – 2026-10-30

### 🚀 Features

- **grammar:** Download, run and stop a local LanguageTool ([bf302cc](https://github.com/LukasDoubleU/Kladde/commit/bf302cc0e2d6f34e8883305d0306ba71ea8f9f49))

### 🐛 Bug fixes

- **grammar:** Download LanguageTool 6.8 from Maven Central ([6cda403](https://github.com/LukasDoubleU/Kladde/commit/6cda403d420928fc953909fc42be5652f962048c))

### 📚 Documentation

- Describe the local LanguageTool ([b483e99](https://github.com/LukasDoubleU/Kladde/commit/b483e998562c7ce94ba8d1367b331d4eaff31c8f))

### 🧪 Tests

- **e2e:** Cover the local LanguageTool without real downloads ([076d1a6](https://github.com/LukasDoubleU/Kladde/commit/076d1a6530e747418423d1af4428aa2de6940345))
- Cover a server that died while running, and the ignored overrides ([5ff10c4](https://github.com/LukasDoubleU/Kladde/commit/5ff10c4ba356a8a1d011abf661819a4e846fb4d9))
## [0.5.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.5.0) – 2026-10-30

### 🚀 Features

- **updater:** Check at every start and every 6 h, show update state on the settings page ([970c17a](https://github.com/LukasDoubleU/Kladde/commit/970c17af3c5c026851318813234b6f50e3ce1be7))

### 📚 Documentation

- Say that Kladde is opinionated ([01cd5e8](https://github.com/LukasDoubleU/Kladde/commit/01cd5e86b21f6c1e063cd11817e239924a6f1b5f))
## [0.4.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.4.0) – 2026-10-29

### 🚀 Features

- **keys:** Ctrl+Shift+A and Ctrl+3 open the command palette ([82f7407](https://github.com/LukasDoubleU/Kladde/commit/82f74078869f90f00ea16834d69e38b41de3032e))
- **ui:** Settings page on Ctrl+Alt+S ([4456a55](https://github.com/LukasDoubleU/Kladde/commit/4456a55cd1066b79e667a3911a8347794cc0f3d2))
- **keys:** Settings page keys in the presets ([96bd46a](https://github.com/LukasDoubleU/Kladde/commit/96bd46aadf8f6e86d30cc29755cdffed0d8f459d))

### 🐛 Bug fixes

- **e2e:** Read backups that vanish while the test lists them ([4f24cbb](https://github.com/LukasDoubleU/Kladde/commit/4f24cbbc942085ddff8431c39a6eccde424816b2))

### ♻️ Refactoring

- **ui:** Describe every setting in one place and share the settings.json writer ([9e56bd8](https://github.com/LukasDoubleU/Kladde/commit/9e56bd8c1413d905b82e5fecde858a5df1e73802))

### 📚 Documentation

- Settings page ([275cd0e](https://github.com/LukasDoubleU/Kladde/commit/275cd0e15765583bbde22efd4fd747a6d76cd66b))

### 🧪 Tests

- **e2e:** Settings page ([bbdd795](https://github.com/LukasDoubleU/Kladde/commit/bbdd79507787518c0971f05dd27d1a4efc5fd1a1))
## [0.3.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.3.0) – 2026-10-29

### 🚀 Features

- **ui:** A notepad as the app icon ([fee9a10](https://github.com/LukasDoubleU/Kladde/commit/fee9a10e42cf51430809dbfc94f83e1fdde779d7))
- **large:** Piece table for editing large files ([d09db6a](https://github.com/LukasDoubleU/Kladde/commit/d09db6a50ed5f62513abd809701a0c3e5b160b3d))
- **large:** Edit, save and back up large files in the backend ([bdea860](https://github.com/LukasDoubleU/Kladde/commit/bdea8602cde0be1a650efb825a7762c715747ccf))
- **large:** Edit large files in the viewer ([cbef742](https://github.com/LukasDoubleU/Kladde/commit/cbef74224a0d51c845ae33d831c0a5cd15ee8061))

### 🐛 Bug fixes

- **e2e:** Keep test instances off screen and never take the focus ([826debf](https://github.com/LukasDoubleU/Kladde/commit/826debfee460007c97563a83b683a99c2fe5b353))
- **e2e:** Move the test window off screen after creating it ([9f6cd19](https://github.com/LukasDoubleU/Kladde/commit/9f6cd19ca85688384d10f0b1047b9c68383e0e3e))
- **e2e:** Clean up after a failed start and time out hanging tests ([0a01cd2](https://github.com/LukasDoubleU/Kladde/commit/0a01cd2ea53ddce8e1667702e70c83d609ba1e4b))
- **large:** Never save edits over a changed original, and keep journal I/O off the edit lock ([0ae6671](https://github.com/LukasDoubleU/Kladde/commit/0ae66718af111fd1302497606d0dd4bc0bed9fc2))
- **large:** Refuse edits until a save has switched to the written file ([db6b155](https://github.com/LukasDoubleU/Kladde/commit/db6b155dfdc1fde1ed32a4bd26ea30302973763a))
- **e2e:** Wait for the end of the startup and show rejected command errors ([e65b42c](https://github.com/LukasDoubleU/Kladde/commit/e65b42ccbd63f6cd7b710173f213f9d99737e988))
- **e2e:** Wait for the DevTools port to be free before launching ([51d88e8](https://github.com/LukasDoubleU/Kladde/commit/51d88e85124820f4ad8cb3c152fe56b14e608426))
- **large:** Refetch the lines when the indexer has finished ([19c5543](https://github.com/LukasDoubleU/Kladde/commit/19c5543e79a69828dc78628e8f40c549bc314e16))
- **ui:** Keep the focus in the command palette after a tab switch ([0bf6084](https://github.com/LukasDoubleU/Kladde/commit/0bf6084daf92375e437e0106312835fd3a8ca2e3))

### 📚 Documentation

- **large:** Document editing in the large file view ([765aa9e](https://github.com/LukasDoubleU/Kladde/commit/765aa9e8f1db1013b0b53df5b72416e463e8c96f))

### 🧪 Tests

- **e2e:** Let Kladde set up WebView2 itself for an isolated profile ([960517f](https://github.com/LukasDoubleU/Kladde/commit/960517fc66c5001e2290c2f32fef97271f50e79f))
- **large:** E2e tests for editing, saving and restoring large files ([d75975e](https://github.com/LukasDoubleU/Kladde/commit/d75975ec9703d418d8cd495f23afc50918bd7169))

### 🏗️ Build and CI

- **e2e:** Show the WebView2 policies and the arguments WebView2 really got ([4e42d13](https://github.com/LukasDoubleU/Kladde/commit/4e42d1385473a6cab3326d29e0f705198e54335b))
- **e2e:** Make the end-to-end job blocking ([b1a73fc](https://github.com/LukasDoubleU/Kladde/commit/b1a73fc0b5b3a2d92a935facd317d4afe79d8765))
## [0.2.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.2.0) – 2026-10-28

### 🚀 Features

- **updater:** Add update check and install commands to the core ([1c7f88a](https://github.com/LukasDoubleU/Kladde/commit/1c7f88aa10c0b3ea83209d70cdaa9f34869d1452))
- **updater:** Announce updates with a banner and a command ([9bb1a7c](https://github.com/LukasDoubleU/Kladde/commit/9bb1a7cf09f3a6b0b08ccc8ba1e11244fa77507f))
- **theme:** Ship all Catppuccin flavors, accent colors and a custom theme.css ([5389bf3](https://github.com/LukasDoubleU/Kladde/commit/5389bf3351e961e05167bbac308107898e64c5cc))
- **large:** UTF-16, regex and Unicode search, growing index ([7f85ded](https://github.com/LukasDoubleU/Kladde/commit/7f85ded874893cb450f6ab1f04743a00b963c1bb))
- **large:** Search options, highlighting, following and open in editor ([ca37b8a](https://github.com/LukasDoubleU/Kladde/commit/ca37b8ab6d30605b24ad148fd914258bfe9bfc21))
- **keys:** Bind CodeMirror's editing commands as actions ([16af8ce](https://github.com/LukasDoubleU/Kladde/commit/16af8ce66a3177a74036ab8892f68866309d8c0b))
- **keys:** Keymap presets, chords and a shortcut editor ([a7a1203](https://github.com/LukasDoubleU/Kladde/commit/a7a120323b1c1cb9efecf77bfa858813bdae8528))
- **grammar:** Add a LanguageTool client in the Rust core ([2653f6e](https://github.com/LukasDoubleU/Kladde/commit/2653f6e82c3460b6145bac7f8212dd30b1b4478d))
- **grammar:** Prepare text for LanguageTool and map findings back ([cde7ef8](https://github.com/LukasDoubleU/Kladde/commit/cde7ef84a8b1e5a45577211b60e691cc68132f54))
- **grammar:** Underline LanguageTool findings with quick fixes ([462d6ae](https://github.com/LukasDoubleU/Kladde/commit/462d6aeabf68ece72dfb4aa79a564dedbab77cc9))

### 🐛 Bug fixes

- **updater:** Keep isolated profiles away from the real update server ([a7ff8bb](https://github.com/LukasDoubleU/Kladde/commit/a7ff8bb293f840d3bb5588092938227aed3715c3))
- **grammar:** Color findings from the theme in every flavor ([7566247](https://github.com/LukasDoubleU/Kladde/commit/75662478082cb04ea59a938e1734e40252b927d8))

### 📚 Documentation

- **updater:** Describe updates, the setting and the release secret ([62869b1](https://github.com/LukasDoubleU/Kladde/commit/62869b1e8326e26c6bb70c832ce5c8eaa55fc589))
- **theme:** Document the theme settings and the theme.css variables ([8a114f8](https://github.com/LukasDoubleU/Kladde/commit/8a114f85f955200426d298b822d11d78437f6c32))
- **keys:** Document presets, chords and the shortcut editor ([41b792e](https://github.com/LukasDoubleU/Kladde/commit/41b792e297fbb80fa4705df4dc27318753058c0f))
- **grammar:** Describe grammar checking and its settings ([025d615](https://github.com/LukasDoubleU/Kladde/commit/025d615a8f05d9a7f8392318f91cce80a1968a3d))
- Collect architecture, decisions, testing, workflow and roadmap ([30b2bef](https://github.com/LukasDoubleU/Kladde/commit/30b2befcef70000ccab5193eccdee9241b637f8c))
- Don't push to main while a release runs ([337ee8d](https://github.com/LukasDoubleU/Kladde/commit/337ee8d48780d8b91ad2bf77408349853a5da255))

### 🧪 Tests

- **updater:** Cover banner, portable decision and daily limit end to end ([d64cff0](https://github.com/LukasDoubleU/Kladde/commit/d64cff01916d08aa0d1d065aa0821d20103f55dd))
- **theme:** Cover flavors, accents, theme.css and the Windows mode ([9b3f4a1](https://github.com/LukasDoubleU/Kladde/commit/9b3f4a1e4a9ed2ba5918f6a7169be9277ae5b716))
- **large:** Cover the viewer end to end and document the new features ([8fd2f88](https://github.com/LukasDoubleU/Kladde/commit/8fd2f881229826b815692ebe67d107751ef8f085))
- **keys:** Cover presets, chords, the shortcut editor and unbinding end to end ([35fc4e0](https://github.com/LukasDoubleU/Kladde/commit/35fc4e0cba936d004c506df9cdc07e47fbab13e5))
- Wait for the command palette before typing into it ([5e8610d](https://github.com/LukasDoubleU/Kladde/commit/5e8610d030a95f184a22db95ff8ac9bf90549e8f))
- **grammar:** Cover grammar checking end to end with a fake server ([be844ff](https://github.com/LukasDoubleU/Kladde/commit/be844ff78f8441a920f95729b4c8fdf2168f33e6))

### 🏗️ Build and CI

- **e2e:** Run end-to-end tests one at a time with a longer start timeout ([d6da332](https://github.com/LukasDoubleU/Kladde/commit/d6da332d520a4e0c238a7caeaeeece3a791f312f))
- **release:** Sign the installer and publish update data ([30ed0b6](https://github.com/LukasDoubleU/Kladde/commit/30ed0b613208d1a0f8d9c29f1e55e5969824b997))
- **e2e:** Run the smoke test first and collect diagnostics on failure ([3661e86](https://github.com/LukasDoubleU/Kladde/commit/3661e8625710f062d0d25081e357db2801dbedb4))
- **e2e:** Make the end-to-end job non-blocking until it runs on the runner ([e9a168a](https://github.com/LukasDoubleU/Kladde/commit/e9a168a40b29bb29a2027de590a7a64659cc8fe2))
- **release:** Push the release commit and the tag atomically ([536fbf1](https://github.com/LukasDoubleU/Kladde/commit/536fbf190db282516877f59ab30a1bec8bc17b99))
## [0.1.0](https://github.com/LukasDoubleU/Kladde/releases/tag/v0.1.0) – 2026-10-27

### 🚀 Features

- **files:** Save files crash-safely ([c6825fe](https://github.com/LukasDoubleU/Kladde/commit/c6825febf537b2574803f6429a9ed0e32b11ebb7))
- **session:** Keep backup versions and support an isolated profile ([01008bd](https://github.com/LukasDoubleU/Kladde/commit/01008bdcac5d22e8291a56d0679ba5019e4c8a66))
- **keys:** Delete the current line with Ctrl+D ([d371cf3](https://github.com/LukasDoubleU/Kladde/commit/d371cf34b5812ea591c379e146c567ceafa71b0b))
- **keys:** Reveal the current file in Explorer with Alt+Shift+W ([c553c48](https://github.com/LukasDoubleU/Kladde/commit/c553c48c421948090cb3dc1ed65717f206bd61dd))
- **session:** Restore an older backup of a tab ([3efe7da](https://github.com/LukasDoubleU/Kladde/commit/3efe7dad8ad34366839ebd733869542e4b7d3f4c))
- **preview:** Render Mermaid diagrams and KaTeX math ([8ba3485](https://github.com/LukasDoubleU/Kladde/commit/8ba3485707ccf45cd7d67adc283e2d23f066b443))
- **compare:** Compare two tabs, a tab with its file on disk or the clipboard ([11f861b](https://github.com/LukasDoubleU/Kladde/commit/11f861b72d46554334f186ba6e65410e934b518f))
- **format:** Format by language, XML, SQL, CSS, YAML, JS/TS, HTML and more ([70178c7](https://github.com/LukasDoubleU/Kladde/commit/70178c72469b43064ac5d00eec939723595ba105))
- **integration:** Register Kladde with Windows file associations ([a596dc3](https://github.com/LukasDoubleU/Kladde/commit/a596dc3da73a5dfd1def336e61a50186755eff54))
- **ui:** Offer Kladde as default editor and add integration commands ([9decf99](https://github.com/LukasDoubleU/Kladde/commit/9decf9983cb27ea88835f25573127a1538c51b81))

### 🐛 Bug fixes

- **session:** Back up while typing instead of after a pause ([6fc581b](https://github.com/LukasDoubleU/Kladde/commit/6fc581b8df8347975cbce8f1488bdfadd5802793))

### 📚 Documentation

- Describe releases and commit conventions, add CLAUDE.md ([84ddcc4](https://github.com/LukasDoubleU/Kladde/commit/84ddcc46b377410aefe1353f76cc4b8d1047c974))
- Describe the data-loss guarantees ([f69ac19](https://github.com/LukasDoubleU/Kladde/commit/f69ac198db5238dd7644d4c813337d85b32d4ecb))

### 🎨 Styling

- **editor:** Theme the search and replace panel ([9fb8c8a](https://github.com/LukasDoubleU/Kladde/commit/9fb8c8afbd07a786fe7e4d47a35e6bd83dfbfc07))

### 🧪 Tests

- Add an end-to-end harness that drives the app through CDP ([5516c11](https://github.com/LukasDoubleU/Kladde/commit/5516c118d932d93c2924ab2ea7f5dbf4bfc7bf73))
- End-to-end tests for hot exit and saving, run in CI ([f382170](https://github.com/LukasDoubleU/Kladde/commit/f38217020cc821324d15074b6358c353e04d5048))
- **preview:** Cover diagrams, math and error boxes, document them ([778fa4d](https://github.com/LukasDoubleU/Kladde/commit/778fa4d122cc460f9229d1966dc576193a867ef2))
- Emulate window focus in the e2e harness ([d2d67f6](https://github.com/LukasDoubleU/Kladde/commit/d2d67f6249bec251b7e07c3f47cd71e73ede81d3))
- **format:** Cover Shift+Alt+F end to end ([a60f063](https://github.com/LukasDoubleU/Kladde/commit/a60f06387c6da6c51ae14839753cd6575feeee6e))
- **integration:** Cover the offer, registration and cleanup end to end ([ab83106](https://github.com/LukasDoubleU/Kladde/commit/ab83106c1e53c0c08f6e2d6702039ce1b00dff09))

### 🏗️ Build and CI

- Enforce Conventional Commits with a commit-msg hook ([0730f9d](https://github.com/LukasDoubleU/Kladde/commit/0730f9df20480e61420e4c7561793f631036caa6))
- Check commit messages, types and Rust tests on every push ([a5242d5](https://github.com/LukasDoubleU/Kladde/commit/a5242d5f929c495a26fe26669e7067e50616d521))
- **release:** Create releases on demand with changelog and exe files ([026ac02](https://github.com/LukasDoubleU/Kladde/commit/026ac02603c0c0525d321c7adb8cb5b4e66ce8ea))
- **installer:** Remove file associations when uninstalling ([3832b73](https://github.com/LukasDoubleU/Kladde/commit/3832b73e2225c698e30c03d201742a4eed50a757))

### 📝 Other changes

- Initial version of Kladde ([d9f8ec3](https://github.com/LukasDoubleU/Kladde/commit/d9f8ec318ad0dde0445529174ae84b077bcb6daf))
- Use Catppuccin Mocha with Rosewater accent as the default theme ([be061f5](https://github.com/LukasDoubleU/Kladde/commit/be061f5fa85cb1a5be671026f9a6b520adb34673))
- Add shortcuts that mouse gesture tools send ([e73173a](https://github.com/LukasDoubleU/Kladde/commit/e73173aba6e36c8a4730391e0060b5bc2c0cf0e3))
- Default to JetBrains Mono and Inter, with ligatures ([a2e2b9d](https://github.com/LukasDoubleU/Kladde/commit/a2e2b9d73ad3cc10171b8bd8c1dd07e9b1de1a0f))
- Add motivation to README ([7235201](https://github.com/LukasDoubleU/Kladde/commit/7235201a5551751a7e4581b551a25d95a537af98))
- New app icon: Catppuccin gradient K ([87bfeab](https://github.com/LukasDoubleU/Kladde/commit/87bfeaba41b2201ceb0cef9548938ae96c251d4d))
- Add JSON formatting, spell checking and instant backups on focus loss ([771668b](https://github.com/LukasDoubleU/Kladde/commit/771668b7fd3d10386bdf5dc975063e0726f7db4a))
- Write the README, add the MIT license and a screenshot ([c6115d0](https://github.com/LukasDoubleU/Kladde/commit/c6115d04c4e67dfb931db05a31fdf83385dd4cfd))
