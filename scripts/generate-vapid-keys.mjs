// Generates a VAPID key pair for Web Push (no dependencies). Run once:  node scripts/generate-vapid-keys.mjs
// Put the output in your environment (Vercel project settings). Keep the private key secret; never commit it.
import { createECDH } from "node:crypto";
const ecdh = createECDH("prime256v1");
ecdh.generateKeys();
console.log(`VAPID_PUBLIC_KEY=${ecdh.getPublicKey().toString("base64url")}`);
console.log(`VAPID_PRIVATE_KEY=${ecdh.getPrivateKey().toString("base64url")}`);
console.log("VAPID_SUBJECT=mailto:you@example.com   # replace with a real contact address or https:// URL");
