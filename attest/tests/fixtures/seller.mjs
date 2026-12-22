// A TLS test seller for the attestor's integration test: counts every request, and every request
// that carries an x402 payment header, so the test can prove a paid request reached the seller
// exactly once (or never).
//
//   node seller.mjs <certs-dir> <https-port> <admin-port> [tls13]
//
//   GET|POST /answer   → 200 JSON echo, with a PAYMENT-RESPONSE header
//   GET      /big      → 200 with a 40 kB body (past the prover's default max_recv)
//   admin: GET /count  → {"total": n, "paid": m}   (plain HTTP on 127.0.0.1:<admin-port>)
//
// `tls13` makes the HTTPS listener TLS 1.3 only, which this TLSNotary build cannot speak.
import fs from "node:fs";
import http from "node:http";
import https from "node:https";

const [dir, port, adminPort, mode] = process.argv.slice(2);
const counts = { total: 0, paid: 0 };

const seller = https.createServer(
  {
    key: fs.readFileSync(`${dir}/server-key.pem`),
    cert: fs.readFileSync(`${dir}/server.pem`),
    minVersion: mode === "tls13" ? "TLSv1.3" : "TLSv1.2",
  },
  (req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      counts.total++;
      if (req.headers["payment-signature"] || req.headers["x-payment"]) counts.paid++;
      const big = req.url.startsWith("/big");
      const body = JSON.stringify({
        path: req.url,
        method: req.method,
        body: Buffer.concat(chunks).toString(),
        pad: big ? "x".repeat(40_000) : "",
      });
      res.writeHead(200, {
        "content-type": "application/json",
        "payment-response": Buffer.from(JSON.stringify({ success: true, transaction: "test" })).toString("base64"),
      });
      res.end(body);
    });
  },
);

const admin = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "application/json", connection: "close" });
  res.end(JSON.stringify(counts));
});

seller.listen(Number(port), "127.0.0.1", () => {
  admin.listen(Number(adminPort), "127.0.0.1", () => console.log("ready"));
});
