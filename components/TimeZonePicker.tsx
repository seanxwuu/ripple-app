"use client";

import { useMemo } from "react";
import { Picker, type Option } from "./Picker";

// A searchable list of every time zone, used wherever a time zone is chosen.
// Search works on the place ("new york", "taipei"), the zone's everyday name
// ("eastern", "pacific") and its offset ("gmt+8").

let cached: Option[] | null = null;
function zones(): Option[] {
  if (cached) return cached;
  let ids: string[] = [];
  try { ids = (Intl as any).supportedValuesOf("timeZone"); } catch {}
  if (!ids.length) ids = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Europe/Berlin", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Taipei", "Asia/Tokyo", "Australia/Sydney"];
  if (!ids.includes("UTC")) ids = ["UTC", ...ids];
  const now = new Date();
  const part = (timeZone: string, timeZoneName: "long" | "shortOffset") => { try { return new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName }).formatToParts(now).find((p) => p.type === "timeZoneName")?.value ?? ""; } catch { return ""; } };
  // The zones most teams pick come first, so "eastern" or "pacific" lands on the obvious one.
  const COMMON = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Europe/Berlin", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Shanghai", "Asia/Taipei", "Asia/Tokyo", "Australia/Sydney", "UTC"].filter((id) => ids.includes(id));
  const option = (id: string, group: string): Option => ({ value: id, label: id.replace(/_/g, " "), hint: [part(id, "long"), part(id, "shortOffset")].filter(Boolean).join(" · "), group });
  cached = [...COMMON.map((id) => option(id, "Common")), ...ids.filter((id) => !COMMON.includes(id)).map((id) => option(id, id.includes("/") ? id.split("/")[0] : "Other"))];
  return cached;
}

export default function TimeZonePicker({ value, onChange, width = 230, disabled, align }: { value: string; onChange: (zone: string) => void; width?: number | string; disabled?: boolean; align?: "left" | "right" }) {
  const options = useMemo(() => {
    const all = zones();
    // A zone saved earlier that this browser does not list still shows, so nothing is silently changed.
    return value && !all.some((o) => o.value === value) ? [{ value, label: value.replace(/_/g, " "), group: "Current" }, ...all] : all;
  }, [value]);
  if (disabled) return <span className="picker" style={{ width }}><button type="button" className="picker-button" disabled aria-label="Time zone"><span>{(value || "Choose a time zone").replace(/_/g, " ")}</span></button></span>;
  return <Picker value={value} options={options} onChange={onChange} ariaLabel="Time zone" placeholder="Search a city, zone or offset…" fallback={value ? value.replace(/_/g, " ") : "Choose a time zone"} width={width} align={align} />;
}
