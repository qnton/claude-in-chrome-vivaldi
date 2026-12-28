# claude-in-chrome-vivaldi

makes the Claude in Chrome extension work in Vivaldi.

```sh
git clone https://github.com/qnton/claude-in-chrome-vivaldi
cd claude-in-chrome-vivaldi
python3 update.py
```

then `vivaldi://extensions` → disable the store version → developer mode on → load unpacked → pick `extension/`.

to update, run `update.py` again and hit reload.

works on macOS with Vivaldi 8.3 and extension 1.0.124. windows/linux untested.

unofficial. grabs the extension from the web store and adds [a small shim](vivaldi-shim.js). background: [claude-code#95975](https://github.com/anthropics/claude-code/issues/95975). thanks to [federicomameli1](https://github.com/federicomameli1/claude-extension-vivaldi-fix) for the groundwork.

MIT
