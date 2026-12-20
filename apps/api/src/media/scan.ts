// Virus scan through a ClamAV daemon (clamd), when CLAMAV_ADDRESS is set.

import { connect } from "node:net";

/** The name of the malware found, or null when the file is clean. */
export function clamScan(address: string, data: Buffer, timeoutMs = 30_000): Promise<string | null> {
  const [host, port] = address.split(":");
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port: Number(port || 3310) });
    let answer = "";
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error("the virus scanner did not answer")));
    socket.on("error", reject);
    socket.on("data", (d) => (answer += d));
    socket.on("close", () => {
      const text = answer.replace(/\0/g, "").trim();
      if (/\bOK$/.test(text)) return resolve(null);
      const found = text.match(/stream: (.+) FOUND$/);
      if (found) return resolve(found[1]);
      reject(new Error(`virus scan failed: ${text || "no answer"}`));
    });
    socket.on("connect", () => {
      socket.write("zINSTREAM\0");
      for (let i = 0; i < data.length; i += 65_536) {
        const chunk = data.subarray(i, i + 65_536);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(chunk.length);
        socket.write(size);
        socket.write(chunk);
      }
      socket.write(Buffer.alloc(4));
    });
  });
}
