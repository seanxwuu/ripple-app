"use client";

import { useLoad } from "@/components/client";

// What this workspace has used on its connected tools: counts of calls, not
// prices, since every tool charges its own way.
const n = (v: number) => v.toLocaleString();
const short = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}k` : String(v));

export default function UsageCard({ path = "usage", title = "Usage" }: { path?: string; title?: string }) {
  const [data] = useLoad<any>(path, null);
  if (!data) return null;
  return (
    <section className="card" style={{ maxWidth: 620 }}>
      <div className="card-head"><div><h2>{title}</h2><span className="small muted">What this workspace has used on its connected tools. These are counts of calls; each tool bills its own way.</span></div></div>
      {data.rows.length === 0 ? <p className="muted">Nothing used yet this month or last.</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>What</th><th>Tool</th><th style={{ textAlign: "right" }}>Today</th><th style={{ textAlign: "right" }}>This month</th><th style={{ textAlign: "right" }}>Last month</th></tr></thead>
            <tbody>
              {data.rows.map((r: any) => (
                <tr key={`${r.kind}:${r.tool}`}>
                  <td>{r.label}</td>
                  <td>{r.tool}{r.kind === "model" && (r.tokensIn || r.tokensOut) ? <div className="small muted">{short(r.tokensIn)} tokens in · {short(r.tokensOut)} out this month</div> : null}</td>
                  <td style={{ textAlign: "right" }}>{n(r.today)}</td><td style={{ textAlign: "right" }}><b>{n(r.month)}</b></td><td style={{ textAlign: "right" }} className="muted">{n(r.lastMonth)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
