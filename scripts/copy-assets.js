// Copy node icons next to the compiled nodes (n8n loads them from dist/).
const fs = require("fs");
const path = require("path");
for (const dir of ["nodes/Vector", "credentials"]) {
  const src = path.join(__dirname, "..", dir);
  for (const f of fs.readdirSync(src)) {
    if (!/\.(svg|png)$/.test(f)) continue;
    fs.mkdirSync(path.join(__dirname, "..", "dist", dir), { recursive: true });
    fs.copyFileSync(path.join(src, f), path.join(__dirname, "..", "dist", dir, f));
  }
}
