import { connected, connector, setting } from "./connections";
import { testBrain } from "./llm";
import { testChannel } from "./social";
import { testMediaTool } from "./mediagen";
import { testSlack } from "./slack";

// A cheap, read-only call per connector that proves the saved settings work.
export async function testConnection(id: string): Promise<{ ok: boolean; message: string }> {
  const c = connector(id);
  // A sign-in connector can be tested with only its app keys saved: the answer says what is still missing.
  const appKeysOnly = Boolean(c?.oauth && setting(id, "clientId") && setting(id, "clientSecret"));
  if (!connected(id) && !appKeysOnly) return { ok: false, message: "Fill in and save the required fields first." };
  try {
    if (c!.brain) return { ok: true, message: await testBrain(id) };
    if (id === "tiktok" || id === "youtube" || id === "x") return { ok: true, message: await testChannel(id) };
    if (id === "meta") return { ok: true, message: await testChannel("facebook") };
    if (id === "slack") return { ok: true, message: await testSlack() };
    if (c!.category === "Video and images" || c!.category === "Music and voice") return { ok: true, message: await testMediaTool(id) };
    return { ok: false, message: "No test is available for this connector. It is checked on first use." };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
