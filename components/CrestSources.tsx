"use client";

import { useEffect, useRef, useState } from "react";
import { api, fmtDate } from "./client";
import { readImage, readText } from "./CrestChat";
import { fuzzy } from "./fuzzy";
import { ask as sure } from "@/components/ask";

/** A file as base64, for the server to read the words out of. */
export const readBytes = (file: File) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(",")[1] ?? ""); r.onerror = () => reject(r.error); r.readAsDataURL(file); });
export const DOCUMENTS = ["pdf", "docx", "pptx", "xlsx", "doc", "ppt", "xls"];
const MAX_AT_ONCE = 60;
// How a source is filed after Crest has read it through.
const TYPES: [string, string][] = [["product", "Product / service"], ["pitch", "Pitch"], ["case_study", "Case study"], ["pricing", "Pricing"], ["company", "About us"], ["competitor", "Competitor"], ["process", "Process"], ["reference", "Background"], ["other", "Other"]];
const TYPE_LABEL: Record<string, string> = Object.fromEntries(TYPES);


// What Crest knows about the company: links, files and pictures the team
// has approved. It drafts and answers from these.
const KIND: Record<string, string> = { link: "Link", file: "File", image: "Picture", note: "Note" };

export default function CrestSources({ locked }: { locked: boolean }) {
  const [data, setData] = useState<any>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState("");
  // Files that were dropped or chosen wait here. Nothing is read into the sources until the person says so.
  const [staged, setStaged] = useState<File[]>([]);
  // The source being edited, with its words as they are being changed.
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const load = () => api("knowledge").then(setData).catch(() => {});
  useEffect(() => { load(); }, []);
  // While sources are still being read through, the list refreshes by itself.
  const filing = data?.filing ?? 0;
  useEffect(() => {
    if (!filing) return;
    const timer = setTimeout(load, 3000);
    return () => clearTimeout(timer);
  }, [filing, data]);
  const [show, setShow] = useState({ type: "", query: "" });
  // When it was added: any time, a recent stretch, or one day picked from the calendar.
  const [when, setWhen] = useState({ range: "", day: "" });
  const dayOf = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const dated = (s: any) => {
    if (!when.range) return true;
    if (when.range === "day") return !when.day || dayOf(s.at) === when.day;
    const start = new Date(); start.setHours(0, 0, 0, 0);
    if (when.range === "yesterday") { const end = start.getTime(); return Date.parse(s.at) >= end - 86_400_000 && Date.parse(s.at) < end; }
    return Date.parse(s.at) >= start.getTime() - (when.range === "week" ? 6 : when.range === "month" ? 29 : 0) * 86_400_000;
  };
  const steer = (action: string) => run(`crawl-${action}`, async () => { setData({ ...data, ...(await api("knowledge-crawl", { body: { action } })) }); });
  // A link can be added together with the pages and files it links to.
  const [follow, setFollow] = useState(false);
  const crawl = data?.crawl;
  useEffect(() => {
    if (!crawl?.running) return;
    const timer = setTimeout(load, 2500);
    return () => clearTimeout(timer);
  }, [crawl]);

  const run = async (key: string, fn: () => Promise<string | void>) => {
    setBusy(key);
    setNote(null);
    try { const out = await fn(); if (out) setNote({ text: out }); } catch (e) { setNote({ text: (e as Error).message, bad: true }); }
    setBusy("");
    load();
  };
  const lines = text.split(/\s*\n\s*/).map((l) => l.trim()).filter(Boolean);
  const links = lines.filter((l) => /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(l));
  const onlyLinks = links.length > 0 && links.length === lines.length;
  // One link with words around it: the words can steer which of its pages are read ("only the product pages, skip the blog").
  const inText = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  const oneLink = onlyLinks ? (links.length === 1 ? links[0] : "") : links.length + inText.filter((u) => !links.includes(u)).length === 1 ? (links[0] ?? inText[0]).replace(/[.,;)]+$/, "") : "";
  const guide = oneLink && !onlyLinks ? text.replace(oneLink, " ").replace(/\s+/g, " ").trim() : "";
  const addTyped = () => run("add", async () => {
    if (oneLink && follow) {
      await api("knowledge", { body: { links: [oneLink], follow: true, guide } });
      setText("");
      return guide ? "Reading the page and the links your instructions point to. New sources appear below as they are read; you can leave this page." : "Reading the page and what it links to in its own content (not the menu or footer). New sources appear below as they are read; you can leave this page.";
    }
    if (onlyLinks) {
      const out = await api("knowledge", { body: { links } });
      const failed = out.added.filter((s: any) => s.error);
      setText("");
      const again = out.added.filter((s: any) => s.already).length;
      const had = again ? ` ${again === links.length ? (again === 1 ? "It was" : "They were") : `${again} ${again === 1 ? "was" : "were"}`} already in your sources, so ${again === 1 ? "it was" : "they were"} read again instead of added twice.` : "";
      return (failed.length ? `${links.length - failed.length} read. ${failed.length} could not be read; the reason is shown on each.` : `${links.length} link${links.length === 1 ? "" : "s"} read.`) + had;
    }
    const out = await api("knowledge", { body: { text, name: text.trim().split("\n")[0].slice(0, 60), note: true } });
    setText("");
    return out.added?.[0]?.already ? `Those exact words are already a source ("${out.added[0].name}"), so nothing was added.` : "Saved as a note.";
  });
  const stage = (files: File[]) => {
    setNote(null);
    setStaged((now) => {
      const have = new Set(now.map((f) => `${f.name}|${f.size}`));
      const all = [...now, ...files.filter((f) => !have.has(`${f.name}|${f.size}`))];
      if (all.length > MAX_AT_ONCE) setNote({ text: `Only the first ${MAX_AT_ONCE} files are kept waiting; add the rest in another go.`, bad: true });
      return all.slice(0, MAX_AT_ONCE);
    });
  };
  const addFiles = (files: File[]) => run("files", async () => {
    setStaged([]);
    let added = 0, same = 0;
    const problems: string[] = [];
    if (files.length > MAX_AT_ONCE) problems.push(`Only the first ${MAX_AT_ONCE} of ${files.length} files were taken; add the rest in another go.`);
    const batch = files.slice(0, MAX_AT_ONCE);
    for (const [n, file] of batch.entries()) {
      setProgress(batch.length > 1 ? `Adding ${n + 1} of ${batch.length}…` : "Adding…");
      const ext = file.name.toLowerCase().split(".").pop() ?? "";
      try {
        let out: any = null;
        if (file.type.startsWith("image/") && file.type !== "image/svg+xml") {
          let image;
          try { image = await readImage(file); } catch { throw new Error("this browser can't open that kind of picture. Save it as a JPG or PNG and add that."); }
          out = await api("knowledge", { body: { name: file.name, image } });
        }
        else if (ext === "html" || ext === "htm" || file.type === "text/html") {
          const doc = new DOMParser().parseFromString(await readText(file), "text/html");
          doc.querySelectorAll("script, style, noscript, svg").forEach((n) => n.remove());
          doc.querySelectorAll("p, div, li, h1, h2, h3, h4, tr, br, section").forEach((n) => n.append("\n"));
          out = await api("knowledge", { body: { name: file.name, text: (doc.body?.textContent || "").replace(/[ \t]+/g, " ") } });
        } else if (file.type.startsWith("text/") || ["txt", "md", "csv", "json", "tsv", "xml", "yaml", "yml"].includes(ext)) out = await api("knowledge", { body: { name: file.name, text: await readText(file) } });
        else {
          // Everything else (PDF, Word, PowerPoint, Excel, zip, SQL, code, anything): the server pulls the words out.
          if (file.size > 20_000_000) throw new Error("it is over 20 MB. Split it, or add a link to it instead.");
          out = await api("knowledge", { body: { name: file.name, file: { data: await readBytes(file) } } });
        }
        // Exactly the same words as a source that is already there: nothing new was kept.
        if (out?.added?.length && out.added.every((x: any) => x.already)) same++; else added++;
      } catch (e) {
        problems.push(`${file.name}: ${(e as Error).message}`);
      }
    }
    setProgress("");
    if (problems.length) throw new Error(`${added ? `${added} added. ` : ""}${problems.join(" ")}`);
    return `${added} file${added === 1 ? "" : "s"} added.${same ? ` ${same} ${same === 1 ? "was" : "were"} already in your sources, so ${same === 1 ? "it was" : "they were"} not added again.` : ""}`;
  });

  const everything: any[] = data?.sources ?? [];
  const counts = everything.reduce<Record<string, number>>((acc, s) => { const k = s.filed?.type; if (k) acc[k] = (acc[k] ?? 0) + 1; if (s.filed?.pitch) acc.offer = (acc.offer ?? 0) + 1; return acc; }, {});
  const q = show.query.trim();
  // What Crest picked for a described need, best first, with its reason for each.
  const [picked, setPicked] = useState<{ asked: string; note: string; why: Record<string, string>; order: string[] } | null>(null);
  const [open, setOpen] = useState(true);
  useEffect(() => { try { setOpen(localStorage.getItem("sources-open") !== "0"); } catch {} }, []);
  const toggle = () => { setOpen(!open); try { localStorage.setItem("sources-open", open ? "0" : "1"); } catch {} };
  const ask = () => run("find", async () => {
    const out = await api("knowledge-find", { body: { question: q } });
    setPicked({ asked: q, note: out.note, why: Object.fromEntries(out.matches.map((m: any) => [m.id, m.why])), order: out.matches.map((m: any) => m.id) });
    setOpen(true);
  });
  const kinds: { id: string; label: string; count: number; title?: string }[] = [
    { id: "", label: "All", count: everything.length },
    ...TYPES.filter(([id]) => counts[id]).map(([id, label]) => ({ id, label, count: counts[id] })),
    ...(counts.offer ? [{ id: "offer", label: "With an offer", count: counts.offer, title: "Sources that contain an offer to a buyer: a POC, pilot, trial or proposal" }] : []),
  ];
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent | KeyboardEvent) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !menu.current?.contains(e.target as Node)) setMenuOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [menuOpen]);
  const typed = (s: any) => dated(s) && (!show.type || (show.type === "offer" ? s.filed?.pitch : s.filed?.type === show.type));
  const sources = picked
    ? picked.order.map((id) => everything.find((s) => s.id === id)).filter((s) => s && typed(s))
    : everything.filter(typed).map((s) => ({ s, score: q ? fuzzy(q, `${s.name} ${s.via ?? ""} ${s.filed?.summary ?? ""} ${(s.filed?.topics ?? []).join(" ")} ${TYPE_LABEL[s.filed?.type] ?? ""}`) : 1 })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.s);
  const off = locked || data?.off;
  return (
    <section className={`card ${dragging ? "dropping" : ""}`} style={{ position: "relative" }}
      onDragOver={(e) => { if (!off && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); if (!off) stage([...e.dataTransfer.files]); }}>
      <div className="card-head" style={{ alignItems: "flex-start" }}>
        <div>
          <h2>Crest {everything.length > 0 && <span className="tag good" style={{ marginLeft: 6 }}>{everything.length} source{everything.length === 1 ? "" : "s"}</span>}</h2>
          <p className="small muted" style={{ marginTop: 3 }}>What Crest knows about your brand. Paste links, drop files of any kind (PDF, Word, PowerPoint, Excel, zip folders, text) or pictures, or type notes: your website, approved marketing material, wording pillars, pricing, product sheets. Crest reads each one through and files it by what it is, then writes captions and answers comments from these, so it does not make things up about you.</p>
        </div>
      </div>
      <textarea rows={4} value={text} disabled={off} onChange={(e) => setText(e.target.value)} className={dragging ? "drop-target" : ""}
        onDragOver={(e) => { if (!off && e.dataTransfer.types.includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDragging(true); } }}
        onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); setDragging(false); if (!off) stage([...e.dataTransfer.files]); } }}
        onPaste={(e) => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); stage(files); } }} placeholder={"Paste links, one per line (a web page, Google Doc or Sheet), or type or paste any text to keep as a note.\nTo read a site: paste one link, tick the box below, and add a line saying what to read or leave out (\"only the product and case study pages, skip the blog\").\nOr drop files right here: any kind (PDF, Word, PowerPoint, Excel, zip, SQL, text, CSV) and pictures, as many as you like."} aria-label="Links or text to add to Crest's sources" />
      {staged.length > 0 && (
        <div className="note info" style={{ marginTop: 8 }}>
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
            <span><b>{staged.length} file{staged.length === 1 ? "" : "s"} waiting.</b> Nothing has been read yet. Take out any you do not want, then add them.</span>
            <span className="row" style={{ flex: "none" }}>
              <button type="button" className="btn sm primary" disabled={off || Boolean(busy)} onClick={() => addFiles(staged)}>Add {staged.length} file{staged.length === 1 ? "" : "s"} to sources</button>
              <button type="button" className="btn sm" disabled={Boolean(busy)} onClick={() => setStaged([])}>Clear</button>
            </span>
          </div>
          <div className="chips" style={{ maxHeight: 132, overflowY: "auto" }}>
            {staged.map((f, n) => <span key={`${f.name}|${f.size}`} className="chip" style={{ cursor: "default" }}>{f.name} <span className="muted">{f.size > 1e6 ? `${(f.size / 1e6).toFixed(1)} MB` : `${Math.max(Math.round(f.size / 1000), 1)} KB`}</span> <button type="button" aria-label={`Take out ${f.name}`} title="Take out" onClick={() => setStaged(staged.filter((_, i) => i !== n))} style={{ border: 0, background: "none", cursor: "pointer", padding: "0 0 0 4px", color: "inherit", font: "inherit" }}>×</button></span>)}
          </div>
        </div>
      )}
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn sm primary" disabled={off || !text.trim() || Boolean(busy)} onClick={addTyped}>{busy === "add" ? "Reading…" : oneLink && follow ? (guide ? "Add link and follow my instructions" : "Add link and what it links to") : onlyLinks ? `Add ${links.length} link${links.length === 1 ? "" : "s"}` : "Add as a note"}</button>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { stage([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <button className="btn sm" disabled={off || Boolean(busy)} onClick={() => picker.current?.click()}>{busy === "files" ? progress || "Adding…" : staged.length ? "Choose more files" : "Choose files or pictures"}</button>
        {oneLink && <label className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6 }} title="Reads this page, then the pages and files (PDF, Word, PowerPoint, Excel) linked from its own content on the same site, and what those link to. The menu across the top and the footer are left alone unless your words ask for them. Each page becomes its own source."><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Also read what it links to on the same site (up to {data?.follows ?? 100} pages and files)</label>}
        {data && !data.ai && <span className="small muted">Pictures need a connected model to be read.</span>}
      </div>
      {oneLink && (follow
        ? <p className="small muted" style={{ marginTop: 6 }}>{guide ? <>Following <b>{oneLink.replace(/^https?:\/\//, "")}</b> with your instructions: "{guide.slice(0, 200)}"{data && !data.ai ? " A model has to be connected for instructions to be applied." : ""}</> : "Links in the page's own content are followed. The menu across the top and the footer (about, support, legal and the like) are left alone. Add a line of your own to say what to read or leave out."}</p>
        : guide ? <p className="small muted" style={{ marginTop: 6 }}>As it stands this is saved as a note. Tick the box to read the link, with your words as instructions for which of its pages to follow.</p> : null)}
      {note && <div className={`note ${note.bad ? "bad" : "info"}`} style={{ marginTop: 10 }}>{note.text}</div>}
      {(data?.dupes ?? 0) > 0 && !off && (
        <div className="note info crawl-note" style={{ marginTop: 10 }}>
          <span>{data.dupes} source{data.dupes === 1 ? " is a copy" : "s are copies"} of another: the same link, or exactly the same words.</span>
          <button type="button" className="btn sm" disabled={Boolean(busy)} title="Keeps one of each (the one filed by a person, else the newest) and takes out the copies" onClick={async () => { if (await sure(`Take out ${data.dupes} cop${data.dupes === 1 ? "y" : "ies"}? One of each is kept.`)) run("dedupe", async () => { const out = await api("knowledge-dedupe", { body: {} }); return `${out.removed} cop${out.removed === 1 ? "y" : "ies"} taken out.`; }); }}>Remove {data.dupes === 1 ? "the copy" : `${data.dupes} copies`}</button>
        </div>
      )}
      {crawl && (crawl.running || Date.now() - Date.parse(crawl.at) < (crawl.ids?.length ? 24 * 3600_000 : 10 * 60_000)) && (
        <div className={`note crawl-note ${crawl.note && !crawl.added ? "bad" : "info"}`} style={{ marginTop: 10 }}>
          <span>{crawl.removed ? `Undone: ${crawl.removed} source${crawl.removed === 1 ? "" : "s"} from ${crawl.url.replace(/^https?:\/\//, "")} taken out again.` : crawl.paused && crawl.running ? `Paused ${crawl.url.replace(/^https?:\/\//, "")}: ${crawl.read} read, ${crawl.added} added${crawl.left ? `, ${crawl.left} still to go` : ""}. Nothing more is read until you continue.` : crawl.stopped ? `Stopped ${crawl.url.replace(/^https?:\/\//, "")}: ${crawl.added} source${crawl.added === 1 ? "" : "s"} added from ${crawl.read} page${crawl.read === 1 ? "" : "s"} and files. What was added is kept.` : crawl.running ? `Following ${crawl.url.replace(/^https?:\/\//, "")}: ${crawl.read} read, ${crawl.added} added${crawl.left ? `, ${crawl.left} to go` : ""}…` : `Finished ${crawl.url.replace(/^https?:\/\//, "")}: ${crawl.added} source${crawl.added === 1 ? "" : "s"} added from ${crawl.read} page${crawl.read === 1 ? "" : "s"} and files${crawl.failed ? `, ${crawl.failed} could not be read` : ""}.`}{crawl.note && (!crawl.added || crawl.guide) ? ` ${crawl.note}` : ""}{!crawl.removed && crawl.skipped ? ` ${crawl.skipped} link${crawl.skipped === 1 ? "" : "s"} left alone (menu, footer${crawl.guide ? ", or ruled out by your instructions" : ""}).` : ""}</span>
          {!off && !crawl.removed && (
            <span className="row" style={{ flex: "none" }}>
              {crawl.running && (crawl.paused
                ? <button type="button" className="btn sm primary" disabled={Boolean(busy)} onClick={() => steer("resume")}>Continue</button>
                : <button type="button" className="btn sm" disabled={Boolean(busy)} onClick={() => steer("pause")}>Pause</button>)}
              {crawl.running && <button type="button" className="btn sm" disabled={Boolean(busy)} title="Ends it here and keeps what was added so far" onClick={() => steer("stop")}>Stop</button>}
              {(crawl.ids?.length ?? 0) > 0 && <button type="button" className="btn sm danger" disabled={Boolean(busy)} title="Takes out every source this run added. Sources that were already in the list stay." onClick={async () => { if ((await sure(`Take out the ${crawl.ids.length} source${crawl.ids.length === 1 ? "" : "s"} this added${crawl.running ? " and stop reading" : ""}?`))) steer("undo"); }}>Undo ({crawl.ids.length})</button>}
            </span>
          )}
        </div>
      )}
      {everything.length > 0 && (
        <div className="source-filter">
          {/* One bubble that opens to the rest, so the row stays short however many kinds there are. */}
          <div className="bubble-menu" ref={menu}>
            <button type="button" className={`chip ${show.type ? "on" : ""}`} aria-haspopup="true" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>{kinds.find((k) => k.id === show.type)?.label ?? "All"} {kinds.find((k) => k.id === show.type)?.count ?? everything.length} <span aria-hidden>▾</span></button>
            {menuOpen && (
              <div className="bubble-pop" role="menu">
                {kinds.map((k) => <button type="button" role="menuitemradio" aria-checked={show.type === k.id} key={k.id || "all"} className={`chip ${show.type === k.id ? "on" : ""}`} title={k.title} onClick={() => { setShow({ ...show, type: k.id }); setMenuOpen(false); }}>{k.label} {k.count}</button>)}
              </div>
            )}
          </div>
          <select className="when-pick" aria-label="When it was added" title="When it was added" value={when.range} onChange={(e) => setWhen({ range: e.target.value, day: e.target.value === "day" ? when.day || dayOf(new Date().toISOString()) : "" })}>
            <option value="">Any date</option><option value="today">Today</option><option value="yesterday">Yesterday</option><option value="week">Last 7 days</option><option value="month">Last 30 days</option><option value="day">Specific date</option>
          </select>
          {when.range === "day" && <input type="date" className="when-day" aria-label="Day added" value={when.day} max={dayOf(new Date().toISOString())} onChange={(e) => setWhen({ range: "day", day: e.target.value })} />}
          <div className="search-pill">
          <input type="text" value={show.query} onChange={(e) => { setShow({ ...show, query: e.target.value }); setPicked(null); }} onKeyDown={(e) => { if (e.key === "Enter" && q.length > 2 && data?.ai && !busy) ask(); }} placeholder="Search, or describe what you need and ask Crest" aria-label="Search sources" />
          <button type="button" className="btn sm primary" disabled={off || Boolean(busy) || q.length < 3 || !data?.ai} title={data?.ai ? "Crest reads how every source is filed and picks the ones that fit what you described" : "Needs a connected model"} onClick={ask}>{busy === "find" ? "Looking…" : "Ask Crest"}</button>
          </div>
          <button type="button" className="btn sm" onClick={toggle} aria-expanded={open}>{open ? "Hide list" : `Show list (${sources.length})`}</button>
        </div>
      )}
      {picked && (
        <div className="find-result" role="status">
          <div>
            <span className="find-asked">Crest found {picked.order.length} for "{picked.asked}"</span>
            <p>{picked.note || (picked.order.length ? "These are the sources that fit." : "Nothing fits.")}</p>
          </div>
          <button type="button" className="btn sm" onClick={() => { setPicked(null); setShow({ ...show, query: "" }); }}>Back to all</button>
        </div>
      )}
      {filing > 0 && <p className="small muted" style={{ marginTop: 8 }}>Crest is reading through {filing} source{filing === 1 ? "" : "s"} to file {filing === 1 ? "it" : "them"}…</p>}
      {everything.length > 0 && sources.length === 0 && <p className="small muted" style={{ marginTop: 10 }}>Nothing matches.{!picked && data?.ai && q.length > 2 ? " Try Ask Crest: it understands a description, not just the words." : ""}</p>}
      {open && sources.length > 0 && (
        <div className="table-wrap source-box" style={{ marginTop: 12 }}>
          <table>
            <thead><tr><th>Source</th><th>Filed as</th><th>Read</th><th /></tr></thead>
            <tbody>
              {sources.map((s) => [
                <tr key={s.id}>
                  <td style={{ maxWidth: 460 }}>{s.url ? <a href={s.url} target="_blank" rel="noreferrer">{s.name}</a> : <b>{s.name}</b>}{s.error && <div className="small" style={{ color: "var(--bad)", whiteSpace: "normal" }}>{s.error}</div>}
                    {picked?.why[s.id] && <div className="small" style={{ whiteSpace: "normal", color: "var(--accent-text)" }}>{picked.why[s.id]}</div>}
                    {s.via && <div className="small muted" style={{ fontWeight: 400 }}>from <button type="button" className="topic" onClick={() => setShow({ ...show, query: s.via.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") })}>{s.via.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</button></div>}
                    {s.filed?.summary && <div className="small muted" style={{ whiteSpace: "normal", fontWeight: 400 }}>{s.filed.summary}</div>}
                    {s.filed?.topics?.length > 0 && <div className="small" style={{ whiteSpace: "normal", marginTop: 3 }}>{s.filed.topics.map((t: string) => <button type="button" key={t} className="topic" onClick={() => setShow({ ...show, query: t })}>{t}</button>)}</div>}
                  </td>
                  <td style={{ whiteSpace: "normal", minWidth: 170 }}>
                    {s.filed ? (
                      <div className="filed">
                        <select value={s.filed.type} disabled={off || Boolean(busy)} aria-label={`How ${s.name} is filed`} onChange={(e) => run(`file-${s.id}`, async () => { await api(`knowledge/${s.id}/file`, { body: { type: e.target.value } }); })}>{TYPES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
                        <button type="button" className={`tag ${s.filed.pitch ? "good" : ""}`} disabled={off || Boolean(busy)} title={s.filed.pitch ? `Contains an offer to a buyer${s.filed.pitchWhy ? `: "${s.filed.pitchWhy}"` : ""}. Click if that is wrong.` : "No POC, pilot, trial or proposal was found in it. Click if it does have one."} onClick={() => run(`file-${s.id}`, async () => { await api(`knowledge/${s.id}/file`, { body: { pitch: !s.filed.pitch } }); })}>{s.filed.pitch ? "Has an offer" : "No offer"}</button>
                        {s.filed.ours === "third_party" && <span className="tag" title="About another vendor's product or general technology; nothing in it says you sell it.">Third party</span>}
                        {s.filed.ours === "ours" && <span className="tag" title="About something your company sells, delivers or services.">Ours</span>}
                      </div>
                    ) : <span className="small muted">{s.error ? "" : data?.ai === false && !filing ? "" : "Reading…"}</span>}
                    <div className="small muted" style={{ marginTop: 3 }}>{KIND[s.kind] ?? s.kind}{s.filed?.by === "person" ? " · filed by hand" : s.filed?.by === "rules" ? " · filed by keywords (no model)" : ""}</div>
                  </td>
                  <td className="small muted">{s.error ? "Not read" : `${s.chars.toLocaleString()} characters${s.truncated ? " (the start of it)" : ""}`} · {fmtDate(s.at)}</td>
                  <td className="actions">
                    {!s.url && <button className="btn sm" disabled={off || Boolean(busy)} onClick={() => (editing?.id === s.id ? setEditing(null) : run(`open-${s.id}`, async () => { const out = await api(`knowledge/${s.id}`); setEditing({ id: s.id, text: out.text }); }))}>{busy === `open-${s.id}` ? "Opening…" : editing?.id === s.id ? "Close" : "Edit"}</button>}
                    {s.url && <button className="btn sm" disabled={off || Boolean(busy)} onClick={() => run(s.id, async () => { const out = await api(`knowledge/${s.id}/reread`, { method: "POST" }); return out.error ? "" : "Read again."; })}>{busy === s.id ? "Reading…" : "Read again"}</button>}
                    <button className="btn sm" disabled={off || Boolean(busy) || Boolean(s.error)} title="Read it through again and file it afresh" onClick={() => run(`file-${s.id}`, async () => { await api(`knowledge/${s.id}/file`, { body: {} }); return "Filed again."; })}>{busy === `file-${s.id}` ? "Reading…" : "File again"}</button>
                    <button className="btn ghost sm" disabled={off} onClick={async () => (await sure(`Remove "${s.name}" from Crest's sources?`)) && run("del", async () => { await api(`knowledge/${s.id}`, { method: "DELETE" }); })}>Remove</button>
                  </td>
                </tr>,
                editing && editing.id === s.id && (
                  <tr key={`${s.id}-edit`}>
                    <td colSpan={4} style={{ whiteSpace: "normal" }}>
                      <textarea rows={Math.min(Math.max(editing.text.split("\n").length + 2, 6), 22)} value={editing.text} onChange={(e) => setEditing({ id: s.id, text: e.target.value })} aria-label={`Edit ${s.name}`} style={{ width: "100%" }} />
                      <div className="row" style={{ marginTop: 8 }}>
                        <button className="btn sm primary" disabled={Boolean(busy) || editing.text.trim().length < 20} onClick={() => run(`save-${s.id}`, async () => { await api(`knowledge/${s.id}`, { method: "PUT", body: { text: editing.text } }); setEditing(null); return "Saved. Crest uses the new wording from now on."; })}>{busy === `save-${s.id}` ? "Saving…" : "Save"}</button>
                        <button className="btn ghost sm" onClick={() => setEditing(null)}>Cancel</button>
                        <span className="small muted">{editing.text.length.toLocaleString()} characters{s.kind === "image" ? " · this is what Crest read from the picture" : ""}</span>
                      </div>
                    </td>
                  </tr>
                ),
              ])}
            </tbody>
          </table>
        </div>
      )}
      {dragging && <div className="drop-hint" style={{ pointerEvents: "none" }}>Drop to add to Crest's sources</div>}
    </section>
  );
}
