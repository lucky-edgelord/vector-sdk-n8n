// Regenerate test/native-methods.json from a vector-sdk-js checkout:  node scripts/native-methods.js ../vector-sdk-js
const fs = require("fs");
const path = require("path");
const src = fs.readFileSync(path.join(process.argv[2] || "../vector-sdk-js", "native/src/lib.rs"), "utf8");
const start = src.indexOf("async fn dispatch");
const body = src.slice(start === -1 ? src.indexOf('"subscription_ready" =>') - 200 : start);
const names = [...body.matchAll(/^\s{8}"([a-z_]+)" =>/gm)].map((m) => m[1]);
const out = [...new Set(names)].sort();
fs.writeFileSync(path.join(__dirname, "..", "test", "native-methods.json"), JSON.stringify(out, null, 1) + "\n");
console.log(`${out.length} methods`);
