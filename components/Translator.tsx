"use client";

import { useEffect } from "react";

// Shows the interface in another language. The app's own wording is written
// in English; when another language is chosen, its dictionary is loaded and
// every piece of interface text that has a translation is swapped on the
// page, including text that appears later. Names, numbers, your own data and
// anything Crest or a model writes are left as they are.
export const LANGUAGES = [
  { id: "en", name: "English" },
  { id: "zh-Hant", name: "繁體中文" },
  { id: "zh-Hans", name: "简体中文" },
  { id: "es", name: "Español" },
] as const;
const KEY = "ripple-lang";
export const currentLanguage = () => { try { const v = localStorage.getItem(KEY); return LANGUAGES.some((l) => l.id === v) ? (v as string) : "en"; } catch { return "en"; } };
export const setLanguage = (id: string) => { try { localStorage.setItem(KEY, id); } catch {} window.location.reload(); };

const SKIP = "script,style,textarea,code,pre,.mono,.bubble.user,[data-no-translate]";
const ATTRS = ["placeholder", "title", "aria-label"];
const squash = (text: string) => text.replace(/\s+/g, " ").trim();

export default function Translator() {
  useEffect(() => {
    // Landing page previews show what a prospect will see, so they are never translated.
    if (window.location.pathname.startsWith("/preview")) return;
    const lang = currentLanguage();
    document.documentElement.lang = lang;
    if (lang === "en") return;
    let dict: Record<string, string> = {};
    let stopped = false;
    let observer: MutationObserver | null = null;

    // A count in front of a phrase ("8 campaigns", "54.3% of sent") is kept and the phrase translated.
    const lookup = (key: string): string | undefined => {
      if (dict[key]) return dict[key];
      const counted = /^([\d.,]+%?)\s+(.+)$/.exec(key);
      return counted && dict[counted[2]] ? `${counted[1]} ${dict[counted[2]]}` : undefined;
    };
    const text = (node: Text) => {
      const parent = node.parentElement;
      if (!parent || parent.closest(SKIP)) return;
      const raw = node.data;
      const key = squash(raw);
      const to = key && lookup(key);
      if (!to || to === key) return;
      node.data = `${/^\s/.test(raw) ? " " : ""}${to}${/\s$/.test(raw) ? " " : ""}`;
    };
    const attrs = (el: Element) => {
      if (el.closest(SKIP)) return;
      for (const name of ATTRS) {
        const value = el.getAttribute(name);
        const to = value && lookup(squash(value));
        if (to && to !== value) el.setAttribute(name, to);
      }
    };
    const sweep = (root: Node) => {
      if (root.nodeType === Node.TEXT_NODE) return text(root as Text);
      if (root.nodeType !== Node.ELEMENT_NODE) return;
      const el = root as Element;
      attrs(el);
      el.querySelectorAll("[placeholder],[title],[aria-label]").forEach(attrs);
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) text(walker.currentNode as Text);
    };

    const settled = new Promise((resolve) => setTimeout(resolve, 600));
    fetch(`/i18n/${lang}.json`)
      .then((r) => (r.ok ? r.json() : {}))
      .then(async (loaded) => {
        // Wait until the page has finished starting up, so React never meets text it did not write.
        await settled;
        if (stopped) return;
        dict = loaded;
        sweep(document.body);
        observer = new MutationObserver((changes) => {
          for (const change of changes) {
            if (change.type === "characterData") text(change.target as Text);
            else if (change.type === "attributes") attrs(change.target as Element);
            else change.addedNodes.forEach(sweep);
          }
        });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
      })
      .catch(() => {});
    return () => { stopped = true; observer?.disconnect(); };
  }, []);
  return null;
}
