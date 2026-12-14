import "../globals.css";
import Sidebar from "@/components/Sidebar";
import SessionGuard from "@/components/SessionGuard";

export default function HubLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="shell">
      <SessionGuard />
      <Sidebar />
      <main className="main">{children}</main>
    </div>
  );
}
