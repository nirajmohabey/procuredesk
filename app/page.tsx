"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type FormEvent } from "react";
import { Activity, AlertCircle, Bell, Building2, Check, CheckCheck, CheckCircle2, ChevronDown, CircleHelp, ClipboardList, Clock3, Download, FileText, FlaskConical, History, LayoutDashboard, Loader2, Menu, Package, Plus, RefreshCw, Search, Send, ShieldCheck, ShoppingBag, Wallet, X } from "lucide-react";

type View = "overview" | "requests" | "approvals" | "budgets" | "orders" | "activity" | "lab";
type Actor = { id: string; name: string; role: string; email?: string; initials?: string };
type Budget = { id: string; department: string; limitCents: number; reservedCents: number; spentCents: number; period: string };
type PurchaseRequest = { id: string; number: string | number; title: string; vendor: string; amountCents: number; department: string; category: string; neededBy: string; description: string; status: string; requesterId: string; requesterName: string; budgetId: string; createdAt: string; updatedAt: string; orderId?: string; orderStatus?: string };
type Audit = { id: string; requestId?: string; actorName: string; action: string; detail: string; createdAt: string };
type Job = { id: string; orderId: string; requestId: string; status: string; attempts: number; leaseUntil?: number | null; lastError?: string };
type Snapshot = { workspace: { id: string; name: string; timezone: string; demo: boolean }; actor: Actor; actors: Actor[]; budgets: Budget[]; requests: PurchaseRequest[]; activity: Audit[]; outbox: Job[]; vendorOrders: unknown[] };
type LabCheck = { name: string; passed: boolean; detail: string };
type LabResult = { checks: LabCheck[]; [key: string]: unknown };
type Draft = { title: string; vendor: string; amount: string; department: string; category: string; neededBy: string; description: string };
type ModalState = { type: "create" | "edit" | "detail" | "approve" | "reject" | "help" | "reset"; requestId?: string } | null;

const navigation: { id: View; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard }, { id: "requests", label: "Requests", icon: ClipboardList },
  { id: "approvals", label: "Approvals", icon: CheckCheck }, { id: "budgets", label: "Budgets", icon: Wallet },
  { id: "orders", label: "Purchase orders", icon: ShoppingBag }, { id: "activity", label: "Activity", icon: History },
  { id: "lab", label: "Reliability lab", icon: FlaskConical },
];
const labels: Record<string, string> = { draft: "Draft", submitted: "Needs approval", approved: "Approved", ordered: "Ordered", received: "Received", rejected: "Rejected", pending_dispatch: "Awaiting dispatch", dispatched: "Dispatched", pending: "Pending", processing: "Processing", leased: "Processing", failed: "Needs attention", completed: "Completed", delivered: "Delivered", done: "Delivered" };
const money = (cents: number, decimals = true) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: decimals ? 2 : 0, maximumFractionDigits: decimals ? 2 : 0 }).format((cents || 0) / 100);
const initials = (name = "") => name.split(" ").slice(0, 2).map((n) => n[0]).join("").toUpperCase();
const date = (value?: string) => !value ? "—" : new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: value.length === 10 ? "UTC" : "America/New_York" }).format(new Date(value.length === 10 ? `${value}T12:00:00Z` : value));
const timestamp = (value: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(new Date(value));
const cleanAction = (action: string) => action.replace(/[_.-]/g, " ").replace(/^./, (c) => c.toUpperCase());
const number = (r: PurchaseRequest) => String(r.number || r.id).startsWith("REQ") ? String(r.number || r.id) : `REQ-${r.number || r.id}`;
const emptyDraft = (): Draft => ({ title: "", vendor: "", amount: "", department: "Engineering", category: "Equipment", neededBy: "2026-11-30", description: "" });

function Status({ value }: { value: string }) { return <span className={`status status-${value}`}><span aria-hidden="true" />{labels[value] || cleanAction(value)}</span>; }
function Avatar({ name, small = false }: { name: string; small?: boolean }) { return <span className={`avatar ${small ? "avatar-small" : ""}`} aria-hidden="true">{initials(name)}</span>; }
function Dialog({ children, onClose, title, wide = false }: { children: ReactNode; onClose: () => void; title: string; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el?.showModal();
    return () => {
      el?.close();
      queueMicrotask(() => {
        const openDialog = document.querySelector<HTMLDialogElement>("dialog[open]");
        if (opener?.isConnected && (!openDialog || openDialog.contains(opener))) opener.focus({ preventScroll: true });
      });
    };
  }, []);
  return <dialog ref={ref} className={`dialog ${wide ? "dialog-wide" : ""}`} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) { const r = ref.current!.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose(); } }}><div className="dialog-header"><div><span className="eyebrow">PROCUREDESK</span><h2>{title}</h2></div><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={20} /></button></div>{children}</dialog>;
}
function Empty({ title, text, action }: { title: string; text: string; action?: ReactNode }) { return <div className="empty-state"><span className="empty-icon"><ClipboardList size={26} /></span><h3>{title}</h3><p>{text}</p>{action}</div>; }
function BudgetBar({ budget, compact = false }: { budget: Budget; compact?: boolean }) {
  const spent = Math.min(100, (budget.spentCents / Math.max(1, budget.limitCents)) * 100);
  const reserved = Math.min(100 - spent, (budget.reservedCents / Math.max(1, budget.limitCents)) * 100);
  return <div className={`budget-row ${compact ? "compact" : ""}`}><div className="budget-row-top"><span><span className={`department-icon department-${budget.department.toLowerCase()}`}>{budget.department.slice(0, 1)}</span><strong>{budget.department}</strong></span><span><b>{money(budget.spentCents + budget.reservedCents, false)}</b><span className="muted"> / {money(budget.limitCents, false)}</span></span></div><div className="budget-bar" role="img" aria-label={`${budget.department}: ${money(budget.spentCents)} spent, ${money(budget.reservedCents)} reserved, ${money(budget.limitCents - budget.spentCents - budget.reservedCents)} available`}><span className="bar-spent" style={{ width: `${spent}%` }} /><span className="bar-reserved" style={{ width: `${reserved}%` }} /></div><div className="budget-row-bottom"><span>{money(budget.limitCents - budget.spentCents - budget.reservedCents, false)} available</span><span>{Math.round(spent + reserved)}% allocated</span></div></div>;
}

function startPortfolioDemoMetrics() {
  const receiver = "https://portfolio-niraj-mohabeys-projects.vercel.app";
  if (location.origin !== "https://procuredesk-xi.vercel.app" || navigator.doNotTrack === "1" ||
      ("globalPrivacyControl" in navigator && navigator.globalPrivacyControl === true)) return;
  let clientId: string | null;
  try {
    if (localStorage.getItem("portfolio.analytics.excluded") === "1") return;
    clientId = localStorage.getItem("portfolio.demo.client");
    if (!clientId || !/^[a-f0-9-]{36}$/.test(clientId)) {
      clientId = crypto.randomUUID();
      localStorage.setItem("portfolio.demo.client", clientId);
    }
  } catch { return; }

  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.title = "Anonymous demo statistics";
  frame.referrerPolicy = "no-referrer";
  frame.src = receiver + "/demo-metrics.html";
  const pending: string[] = [];
  let ready = false;
  function sendAction(action: string) {
    frame.contentWindow?.postMessage({ channel: "portfolio-demo-v1", type: "action", action }, receiver);
  }
  frame.addEventListener("load", () => {
    frame.contentWindow?.postMessage({
      channel: "portfolio-demo-v1", type: "open", clientId,
      fromPortfolio: document.referrer.startsWith(receiver + "/")
    }, receiver);
    ready = true;
    pending.splice(0).forEach(sendAction);
  }, { once: true });
  function record(event: MouseEvent) {
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest("button, a");
    if (!(control instanceof HTMLElement)) return;
    const targets: Record<string, string> = { "Overview": "overview", "Requests": "requests", "Approvals": "approvals", "Budgets": "budgets", "Purchase orders": "orders", "Activity": "activity", "Reliability lab": "lab", "Help & product guide": "open_guide", "How it works": "open_guide", "New request": "new_request" };
    const label = (control.matches(".nav-item") ? control.querySelector("span")?.textContent : control.textContent)?.trim() || "";
    if (!Object.prototype.hasOwnProperty.call(targets, label)) return;
    const action = targets[label];
    if (ready) sendAction(action);
    else if (pending.length < 20) pending.push(action);
  }
  document.addEventListener("click", record, true);
  document.body.appendChild(frame);
  return () => {
    document.removeEventListener("click", record, true);
    frame.remove();
  };
}

export default function Home() {
  useEffect(startPortfolioDemoMetrics, []);
  const [view, setView] = useState<View>("overview");
  const [org, setOrg] = useState("atlas");
  const [actorId, setActorId] = useState("alex");
  const [data, setData] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [modal, setModal] = useState<ModalState>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [formError, setFormError] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [mobileNav, setMobileNav] = useState(false);
  const [mobileViewport, setMobileViewport] = useState(false);
  const [notifications, setNotifications] = useState(false);
  const [lab, setLab] = useState<LabResult | null>(null);
  const [clock, setClock] = useState(Date.now());
  const actionKeys = useRef<Map<string, string>>(new Map());
  const loadSequence = useRef(0);
  const context = useRef({ actorId, org });
  context.current = { actorId, org };
  const searchInput = useRef<HTMLInputElement>(null);
  const menuToggle = useRef<HTMLButtonElement>(null);
  const navigationPanel = useRef<HTMLElement>(null);

  const load = useCallback(async (quiet = false) => {
    if (context.current.actorId !== actorId || context.current.org !== org) return;
    const sequence = ++loadSequence.current;
    const current = () => sequence === loadSequence.current && context.current.actorId === actorId && context.current.org === org;
    if (!quiet) setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/workspace?actor=${encodeURIComponent(actorId)}&org=${encodeURIComponent(org)}`, { cache: "no-store" });
      const result = await response.json() as Record<string, any>;
      if (!response.ok) throw new Error(result.error?.message || "Your workspace could not be loaded.");
      if (current()) setData(result as Snapshot);
    } catch (e) { if (current()) setError(e instanceof Error ? e.message : "Your workspace could not be loaded."); }
    finally { if (current()) setLoading(false); }
  }, [actorId, org]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("view") === "lab") setView("lab");
  }, []);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(null), 6500); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => { setModal(null); setFormError(""); setSearch(""); setFilter("all"); setLab(null); }, [org, actorId]);
  useEffect(() => { const interval = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(interval); }, []);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 680px)");
    const update = () => { setMobileViewport(query.matches); if (!query.matches) setMobileNav(false); };
    update(); query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (mobileViewport && mobileNav) navigationPanel.current?.querySelector<HTMLButtonElement>('button[aria-current="page"]')?.focus();
  }, [mobileNav, mobileViewport]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !(e.target instanceof HTMLElement && (e.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)))) { if (searchInput.current?.offsetParent !== null) { e.preventDefault(); searchInput.current?.focus(); } }
      if (e.key === "Escape") { setNotifications(false); if (mobileViewport && mobileNav) { setMobileNav(false); menuToggle.current?.focus(); } }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileViewport, mobileNav]);

  async function mutate(action: string, fields: Record<string, unknown> = {}, success?: string) {
    if (busy) return null;
    const payload = { action, actor: actorId, org, ...fields };
    const intent = JSON.stringify(payload);
    let key = actionKeys.current.get(intent);
    if (!key) { key = crypto.randomUUID(); actionKeys.current.set(intent, key); }
    setBusy(action); setFormError("");
    try {
      const response = await fetch("/api/actions", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(payload) });
      const result = await response.json() as Record<string, any>;
      if (!response.ok) { if (response.status === 409) await load(true); throw new Error(result.error?.message || "This action could not be completed."); }
      actionKeys.current.delete(intent);
      await load(true);
      if (success) setToast({ message: success });
      return result;
    } catch (e) { const message = e instanceof Error ? e.message : "This action could not be completed. Please try again."; setFormError(message); setToast({ message, error: true }); return null; }
    finally { setBusy(""); }
  }

  const requests = data?.requests || [];
  const budgets = data?.budgets || [];
  const activity = data?.activity || [];
  const actor = data?.actor;
  const canApprove = ["approver", "administrator", "admin"].includes(actor?.role || "");
  const canCreate = actor?.role !== "finance";
  const canOperate = ["approver", "administrator", "admin"].includes(actor?.role || "");
  const canReset = actor?.role === "administrator";
  const personalView = actor?.role === "employee";
  const pending = requests.filter((r) => r.status === "submitted");
  const totals = budgets.reduce((t, b) => ({ limit: t.limit + b.limitCents, reserved: t.reserved + b.reservedCents, spent: t.spent + b.spentCents }), { limit: 0, reserved: 0, spent: 0 });
  const selected = requests.find((r) => r.id === modal?.requestId);
  const selectedBudget = budgets.find((b) => b.id === selected?.budgetId || b.department === selected?.department);
  const orders = requests.filter((r) => r.orderId);
  const selectedActivity = selected ? activity.filter((a) => a.requestId === selected.id) : [];
  const filtered = useMemo(() => requests.filter((r) => (filter === "all" || r.status === filter) && `${r.title} ${r.vendor} ${r.requesterName} ${r.department} ${number(r)}`.toLowerCase().includes(search.toLowerCase())), [requests, filter, search]);

  function closeMobileNavigation() { setMobileNav(false); if (mobileViewport) menuToggle.current?.focus(); }
  function navigate(next: View) { setView(next); setFilter("all"); setSearch(""); closeMobileNavigation(); }
  function openCreate() { setDraft({ ...emptyDraft(), department: budgets[0]?.department || "Engineering" }); setFormError(""); setModal({ type: "create" }); }
  function openEdit(r: PurchaseRequest) { setDraft({ title: r.title, vendor: r.vendor, amount: (r.amountCents / 100).toFixed(2), department: r.department, category: r.category || "Equipment", neededBy: r.neededBy?.slice(0, 10) || "2026-11-30", description: r.description }); setFormError(""); setModal({ type: "edit", requestId: r.id }); }
  async function saveDraft(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(draft.amount) || Number(draft.amount) <= 0) { setFormError("Enter a positive USD amount with no more than two decimal places."); return; }
    const [dollars, cents = ""] = draft.amount.split(".");
    const amountCents = Number(dollars) * 100 + Number(cents.padEnd(2, "0"));
    if (amountCents > 100000000) { setFormError("The maximum request amount is $1,000,000.00."); return; }
    const { amount: _amount, ...fields } = draft;
    const result = await mutate(modal?.type === "edit" ? "update" : "create", { ...fields, amountCents, ...(modal?.type === "edit" ? { requestId: modal.requestId } : {}) }, modal?.type === "edit" ? "Draft updated. Your changes are saved." : "Request saved as a draft. Review it before submitting.");
    if (result) { setModal(null); setView("requests"); setFilter("draft"); }
  }
  async function decide(kind: "approve" | "reject") {
    if (!selected) return;
    const result = await mutate(kind, { requestId: selected.id, ...(kind === "reject" ? { reason: rejectReason } : {}) }, kind === "approve" ? "Request approved. Funds reserved and purchase order created." : "Request rejected. The decision has been recorded.");
    if (result) setModal({ type: "detail", requestId: selected.id });
  }
  async function runLab() { const result = await mutate("lab"); if (result) { const r = result.result || result; setLab(r as LabResult); } }
  function exportRequests() {
    const escape = (v: unknown) => { const raw = String(v ?? ""); const safe = /^[=+\-@\t\r\n]/.test(raw) ? `'${raw}` : raw; return `"${safe.replace(/"/g, '""')}"`; };
    const csv = [["Request", "Title", "Vendor", "Department", "Amount (USD)", "Status", "Requester", "Needed by"], ...filtered.map((r) => [number(r), r.title, r.vendor, r.department, (r.amountCents / 100).toFixed(2), labels[r.status] || r.status, r.requesterName, r.neededBy])].map((row) => row.map(escape).join(",")).join("\r\n");
    const a = document.createElement("a"); const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" })); a.href = url; a.download = `procuredesk-${org}-requests.csv`; a.click(); URL.revokeObjectURL(url); setToast({ message: "Request report exported as CSV." });
  }
  function retryControl(job: Job) {
    if (job.status === "pending") return <span className="muted">Awaiting dispatch</span>;
    if (!canOperate || !["failed", "leased", "processing"].includes(job.status)) return <span className="muted">—</span>;
    const remaining = Math.max(0, Math.ceil(((job.leaseUntil || 0) - clock) / 1000));
    const leased = ["leased", "processing"].includes(job.status) && remaining > 0;
    return <button className="text-button" disabled={!!busy || leased} title="Return this job to the dispatch queue; dispatch is a separate step." onClick={() => void mutate("retry", { jobId: job.id }, "Job queued. Choose Dispatch next order to send it.")}><RefreshCw size={14} />{leased ? `Queue in ${remaining}s` : "Queue for dispatch"}</button>;
  }
  function RequestTable({ items, showRequester = true }: { items: PurchaseRequest[]; showRequester?: boolean }) {
    if (!items.length) return <Empty title={search ? "No matching requests" : "Nothing here yet"} text={search ? "Try a different title, vendor, person, or request number." : "New requests will appear here as your team gets to work."} />;
    return <div className="table-scroll"><table className="request-table"><thead><tr><th>Request</th>{showRequester && <th>Requested by</th>}<th>Amount</th><th>Status</th><th>Needed by</th><th><span className="sr-only">Open request</span></th></tr></thead><tbody>{items.map((r) => <tr key={r.id}><td><button className="request-title" onClick={() => { setFormError(""); setModal({ type: "detail", requestId: r.id }); }}><span className={`vendor-mark vendor-${r.category?.toLowerCase() || "equipment"}`}>{initials(r.vendor).slice(0, 2)}</span><span><strong>{r.title}</strong><small>{number(r)}<span>·</span>{r.vendor}</small></span></button></td>{showRequester && <td><div className="person-cell"><Avatar name={r.requesterName} small /><span>{r.requesterName}</span></div></td>}<td className="amount-cell">{money(r.amountCents)}</td><td><Status value={r.status} /></td><td className="date-cell">{date(r.neededBy)}</td><td><button className="table-open" aria-label={`View ${number(r)}`} onClick={() => { setFormError(""); setModal({ type: "detail", requestId: r.id }); }}><FileText size={17} /></button></td></tr>)}</tbody></table></div>;
  }
  const pageHead = (eyebrow: string, title: string, subtitle: string, action?: ReactNode) => <div className="page-heading"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{subtitle}</p></div><div className="heading-actions">{action}</div></div>;
  const newButton = canCreate ? <button className="button button-primary" onClick={openCreate}><Plus size={18} />New request</button> : undefined;
  const renderActivity = (items: Audit[], detailed = false) => items.length ? <div className={`activity-list ${detailed ? "activity-detailed" : ""}`}>{items.map((a) => <div className="activity-item" key={a.id}><span className={`activity-glyph ${a.action.includes("reject") ? "glyph-amber" : ""}`}>{a.action.includes("approv") || a.action.includes("receiv") ? <Check size={15} /> : a.action.includes("dispatch") || a.action.includes("order") ? <Package size={15} /> : <FileText size={15} />}</span><div><div className="activity-text"><strong>{a.actorName || "System"}</strong> {a.detail || cleanAction(a.action)}</div><div className="activity-meta">{a.requestId && <button onClick={() => setModal({ type: "detail", requestId: a.requestId })}>{requests.find((r) => r.id === a.requestId) ? number(requests.find((r) => r.id === a.requestId)!) : a.requestId}</button>}<time dateTime={a.createdAt}>{timestamp(a.createdAt)}</time></div></div></div>)}</div> : <p className="quiet-empty">No activity to show yet.</p>;

  return <div className="app-shell">
    <a className="skip-link" href="#main-content">Skip to workspace</a>
    {mobileNav && <button className="nav-scrim" aria-label="Close navigation" onClick={closeMobileNavigation} />}
    <aside ref={navigationPanel} id="workspace-navigation" className={`sidebar ${mobileNav ? "sidebar-open" : ""}`} inert={mobileViewport && !mobileNav} aria-hidden={mobileViewport && !mobileNav ? true : undefined}>
      <a className="brand" href="#" onClick={(e) => { e.preventDefault(); navigate("overview"); }}><span className="brand-symbol"><span /><span /></span><span>ProcureDesk<span className="brand-period">.</span></span></a>
      <div className="sidebar-caption">WORKSPACE</div>
      <nav aria-label="Main navigation">{navigation.map(({ id, label, icon: Icon }) => <button key={id} className={`nav-item ${view === id ? "active" : ""} ${id === "lab" ? "nav-lab" : ""}`} onClick={() => navigate(id)} aria-current={view === id ? "page" : undefined}><Icon size={19} strokeWidth={1.7} /><span>{label}</span>{id === "approvals" && pending.length > 0 && <span className="nav-count">{pending.length}</span>}{id === "lab" && <span className="nav-new">LAB</span>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="workspace-health"><span className="health-icon"><ShieldCheck size={19} /></span><div><strong>Every dollar accounted for</strong><p>Budgets protected. Decisions traced.</p></div></div><button className="nav-item" onClick={() => setModal({ type: "help" })}><CircleHelp size={19} strokeWidth={1.7} /><span>Help & product guide</span></button><div className="sidebar-workspace"><span className="company-logo">{org === "atlas" ? "A" : "N"}</span><div><strong>{data?.workspace.name || (org === "atlas" ? "Atlas Studio" : "Nova Labs")}</strong><span>Demo workspace</span></div><span className="demo-pill">DEMO</span></div></div>
    </aside>
    <div className="workspace-shell">
      <header className="topbar"><div className="topbar-left"><button ref={menuToggle} className="icon-button mobile-menu" onClick={() => setMobileNav(true)} aria-label="Open navigation" aria-controls="workspace-navigation" aria-expanded={mobileNav}><Menu size={22} /></button><div className="workspace-select"><Building2 size={18} /><select aria-label="Select organization" disabled={!!busy} value={org} onChange={(e) => { setData(null); setOrg(e.target.value); }}><option value="atlas">Atlas Studio</option><option value="nova">Nova Labs</option></select><ChevronDown size={14} aria-hidden="true" /></div><span className="topbar-divider" /><span className="topbar-page">{navigation.find((n) => n.id === view)?.label}</span></div><div className="topbar-right"><label className="search-box"><Search size={17} /><input ref={searchInput} aria-label="Search requests" placeholder="Search requests…" value={search} onChange={(e) => { setSearch(e.target.value); setFilter("all"); if (e.target.value) setView("requests"); }} /><kbd>/</kbd></label><button className={`icon-button notification-button ${notifications ? "selected" : ""}`} aria-label="Show recent activity" aria-expanded={notifications} onClick={() => setNotifications(!notifications)}><Bell size={19} />{activity.length > 0 && <span />}</button><div className="persona-select"><Avatar name={actor?.name || "Alex Morgan"} /><select aria-label="Act as demo persona" disabled={!!busy} value={actorId} onChange={(e) => { setData(null); setActorId(e.target.value); }}><option value="alex">Alex · Approver</option><option value="maya">Maya · Employee</option><option value="jordan">Jordan · Finance</option><option value="admin">Niraj · Admin</option></select><ChevronDown size={13} aria-hidden="true" /></div></div>{notifications && <div className="notification-panel"><div className="section-heading"><h3>Recent activity</h3><button className="icon-button" aria-label="Close activity panel" onClick={() => setNotifications(false)}><X size={17} /></button></div>{renderActivity(activity.slice(0, 4))}<button className="text-button" onClick={() => { navigate("activity"); setNotifications(false); }}>View all activity</button></div>}</header>
      <main id="main-content" className="main-content">
        <div className="demo-notice"><span className="notice-icon"><FlaskConical size={15} /></span><span><strong>This browser has its own private demo workspace.</strong> Explore the purchasing workflow. No real purchases are made.</span><button onClick={() => setModal({ type: "help" })}>How it works</button></div>
        {loading && <div className="loading-state" role="status"><Loader2 className="spin" size={25} /><h2>Opening your workspace</h2><p>Getting your requests and budgets ready.</p></div>}
        {!loading && error && <div className="load-error" role="alert"><AlertCircle size={30} /><h2>We couldn’t open this workspace</h2><p>{error}</p><div><button className="button button-primary" onClick={() => void load()}><RefreshCw size={16} />Try again</button></div></div>}
        {!loading && !error && data && <>
          {view === "overview" && <>
            {pageHead("WORKSPACE OVERVIEW", `Good afternoon, ${actor?.name?.split(" ")[0] || "Alex"}.`, "A clear view of what’s moving, what needs you, and what’s left to spend.", newButton)}
            <div className="metrics-grid"><div className="metric-card metric-featured"><div className="metric-label">Available to spend<span className="metric-icon"><Wallet size={17} /></span></div><div className="metric-value">{money(totals.limit - totals.reserved - totals.spent, false)}</div><div className="metric-foot"><span className="metric-dot" />Company total · {budgets.length} departments</div></div><div className="metric-card"><div className="metric-label">{personalView ? "My pending requests" : "Pending approvals"}<span className="metric-icon amber"><Clock3 size={17} /></span></div><div className="metric-value">{pending.length}<span className="metric-unit">requests</span></div><button className="metric-link" onClick={() => navigate("approvals")}>{money(pending.reduce((t, r) => t + r.amountCents, 0), false)} awaiting a decision</button></div><div className="metric-card"><div className="metric-label">Committed spend<span className="metric-icon blue"><ShoppingBag size={17} /></span></div><div className="metric-value">{money(totals.reserved, false)}</div><div className="metric-foot">Company total awaiting receipt</div></div><div className="metric-card"><div className="metric-label">{personalView ? "My completed purchases" : "Completed purchases"}<span className="metric-icon"><CheckCircle2 size={17} /></span></div><div className="metric-value">{requests.filter((r) => r.status === "received").length}<span className="metric-unit">received</span></div><div className="metric-foot">Company total spent: {money(totals.spent, false)}</div></div></div>
            <div className="overview-middle"><section className="panel budget-panel"><div className="panel-header"><div><h2>Department budgets</h2><p>Make room for the work that matters.</p></div><span className="period-pill">November 2026</span></div><div className="budget-legend"><span><i className="legend-spent" />Spent</span><span><i className="legend-reserved" />Reserved</span><span><i className="legend-available" />Available</span></div><div className="budget-rows">{budgets.map((b) => <BudgetBar key={b.id} budget={b} />)}</div><div className="panel-bottom"><span>One shared view. No spreadsheet guesswork.</span><button className="text-button" onClick={() => navigate("budgets")}>View budgets</button></div></section><section className="focus-card"><div className="focus-top"><span className="focus-icon"><CheckCheck size={23} /></span><span className="small-label">YOUR NEXT MOVE</span></div><h2>{pending.length ? (canApprove ? "Keep good work moving." : personalView ? "Your requests are moving." : "A clear view of what comes next.") : "You’re all caught up."}</h2><p>{pending.length ? canApprove ? `${pending.length} requests are ready for a decision. Review the details, check the budget, and give your team the go-ahead.` : personalView ? `${pending.length} of your requests are waiting for an approver. Follow their progress and review the details here.` : `${pending.length} team requests are awaiting an approver. Inspect the details and see how they fit within department budgets.` : "There are no requests waiting for approval. Your team’s next idea has room to grow."}</p><div className="focus-amount"><span>{pending.length ? money(pending.reduce((t, r) => t + r.amountCents, 0), false) : money(totals.limit - totals.reserved - totals.spent, false)}</span><small>{pending.length ? "total requested" : "available to spend"}</small></div><button className="button focus-button" onClick={() => navigate(pending.length && canApprove ? "approvals" : "requests")}><CheckCheck size={17} />{pending.length && canApprove ? "Review approvals" : "View requests"}</button><div className="focus-assurance"><ShieldCheck size={14} />Budget checks happen on every approval.</div></section></div>
            <div className="overview-bottom"><section className="panel requests-panel"><div className="panel-header"><div><h2>{personalView ? "Your submitted requests" : "Requests needing attention"}</h2><p>{canApprove ? "A little momentum starts with a decision." : "Follow the requests waiting for an approver."}</p></div><button className="text-button" onClick={() => navigate("requests")}>View all requests</button></div><RequestTable items={pending.slice(0, 4)} showRequester={false} /></section><section className="panel recent-panel"><div className="panel-header"><div><h2>Recent activity</h2><p>The story behind the spend.</p></div><Activity size={18} className="muted" /></div>{renderActivity(activity.slice(0, 4))}<div className="panel-bottom"><button className="text-button" onClick={() => navigate("activity")}>See full audit trail</button></div></section></div>
          </>}
          {view === "requests" && <>
            {pageHead("PURCHASING", "Every request, in one place.", "From a first idea to a confirmed delivery. Follow every step.", <><button className="button button-secondary" onClick={exportRequests}><Download size={16} />Export CSV</button>{newButton}</>)}
            <section className="panel"><div className="list-toolbar"><div className="filter-tabs" aria-label="Filter requests">{[["all", "All requests"], ["submitted", "Needs approval"], ["draft", "Drafts"], ["received", "Received"]].map(([value, label]) => <button key={value} onClick={() => setFilter(value)} className={filter === value ? "active" : ""}>{label}<span>{value === "all" ? requests.length : requests.filter((r) => r.status === value).length}</span></button>)}</div><select className="field-select status-filter" aria-label="Filter by request status" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="all">All statuses</option>{["draft", "submitted", "approved", "ordered", "received", "rejected"].map((s) => <option key={s} value={s}>{labels[s]}</option>)}</select></div><RequestTable items={filtered} /><div className="table-footer"><span>{filtered.length} of {requests.length} requests</span><span>All amounts in USD</span></div></section>
          </>}
          {view === "approvals" && <>
            {pageHead("APPROVAL INBOX", "Good decisions start here.", "Review what your team needs. We’ll check the budget before you commit.", <span className="count-pill">{pending.length} awaiting review</span>)}
            {!canApprove && <div className="info-banner"><ShieldCheck size={18} /><span>You’re viewing as {actor?.name}, {actor?.role}. Switch to Alex or Niraj to make approval decisions.</span></div>}
            <div className="approval-summary"><div><span>Total awaiting approval</span><strong>{money(pending.reduce((t, r) => t + r.amountCents, 0))}</strong></div><div><span>Available across departments</span><strong>{money(totals.limit - totals.reserved - totals.spent)}</strong></div><div className="summary-explainer"><ShieldCheck size={22} /><p>Funds are reserved only when a request is approved. Each department’s budget is checked separately.</p></div></div>
            <div className="approval-cards">{pending.length ? pending.map((r) => { const b = budgets.find((b) => b.id === r.budgetId || b.department === r.department); const available = b ? b.limitCents - b.spentCents - b.reservedCents : 0; const own = r.requesterId === actor?.id; return <article className="panel approval-card" key={r.id}><div className="approval-card-top"><span className={`vendor-mark vendor-${r.category?.toLowerCase()}`}>{initials(r.vendor)}</span><Status value={r.status} /></div><button className="approval-title" onClick={() => setModal({ type: "detail", requestId: r.id })}>{r.title}</button><div className="approval-subtitle">{number(r)} · {r.vendor}</div><p className="approval-description">{r.description || "The team is requesting this purchase to support their work."}</p><div className="approval-value"><strong>{money(r.amountCents)}</strong><span>{r.category}</span></div><div className="approval-budget"><div><span>{r.department} budget</span><strong>{money(available, false)} available</strong></div><span className={`budget-check ${available < r.amountCents ? "insufficient" : ""}`}>{available >= r.amountCents ? <><CheckCircle2 size={14} />Within budget</> : <><AlertCircle size={14} />Exceeds available budget</>}</span></div><div className="approval-person"><div className="person-cell"><Avatar name={r.requesterName} small /><span>{r.requesterName}</span></div><span>Needed {date(r.neededBy)}</span></div><div className="approval-actions"><button className="button button-secondary" onClick={() => setModal({ type: "detail", requestId: r.id })}>View details</button><button className="button button-primary" disabled={!canApprove || own || !!busy} title={own ? "You cannot approve your own request." : !canApprove ? "An approver role is required." : undefined} onClick={() => { setFormError(""); setModal({ type: "approve", requestId: r.id }); }}><Check size={16} />Approve</button></div>{own && <p className="card-permission">A teammate must approve your own requests.</p>}</article>; }) : <section className="panel full-span"><Empty title="Your inbox is clear" text="New submitted requests will appear here when your team needs a decision." /></section>}</div>
          </>}
          {view === "budgets" && <>
            {pageHead("FINANCE OVERVIEW", "A place for every dollar.", "Know what’s spent, what’s committed, and what’s still possible.", <span className="period-pill">November 2026 · USD</span>)}
            <div className="ledger-summary"><div><span>Total budget</span><strong>{money(totals.limit, false)}</strong></div><div><span><i className="legend-spent" />Spent</span><strong>{money(totals.spent, false)}</strong></div><div><span><i className="legend-reserved" />Reserved</span><strong>{money(totals.reserved, false)}</strong></div><div className="ledger-available"><span>Available</span><strong>{money(totals.limit - totals.reserved - totals.spent, false)}</strong></div></div>
            <div className="budget-cards">{budgets.map((b) => <section className="panel budget-detail-card" key={b.id}><div className="section-heading"><div className="department-heading"><span className={`department-icon department-${b.department.toLowerCase()}`}>{b.department.slice(0, 1)}</span><h2>{b.department}</h2></div><span className="small-label">MONTHLY BUDGET</span></div><div className="budget-limit">{money(b.limitCents, false)}</div><BudgetBar budget={b} compact /><dl className="budget-breakdown"><div><dt><i className="legend-spent" />Spent</dt><dd>{money(b.spentCents)}</dd></div><div><dt><i className="legend-reserved" />Reserved</dt><dd>{money(b.reservedCents)}</dd></div><div className="available-row"><dt>Available to spend</dt><dd>{money(b.limitCents - b.reservedCents - b.spentCents)}</dd></div></dl><button className="button button-secondary full-width" onClick={() => { navigate("requests"); setSearch(b.department); }}>View department requests</button></section>)}</div>
            <section className="panel budget-definitions"><ShieldCheck size={24} /><div><h3>Simple balances. Strong boundaries.</h3><p><strong>Available = budget − reserved − spent.</strong> Approval reserves funds. A confirmed receipt moves the same amount from reserved to spent. Rejected requests do not affect balances. Budget decisions use integer cents and atomic database operations.</p><p className="muted">This release supports one item per request, USD, and a monthly department budget. Refunds, cancellation after approval, tax calculation, and split receipts are outside this demo.</p></div></section>
          </>}
          {view === "orders" && <>
            {pageHead("PURCHASE ORDERS", "Approved. Ordered. Delivered.", "Follow each commitment through to a confirmed receipt.", canOperate ? <button className="button button-primary" disabled={!!busy} onClick={() => void mutate("dispatch", {}, "Dispatch attempt complete. Check the order status below.")}>{busy === "dispatch" ? <Loader2 className="spin" size={17} /> : <Send size={17} />}Dispatch next order</button> : undefined)}
            <div className="info-banner"><FlaskConical size={18} /><span><strong>Simulated vendor.</strong> Dispatch and receipt controls exercise real database changes in your demo. They never contact a supplier.</span></div>
            <section className="panel"><div className="panel-header"><div><h2>Order tracking</h2><p>{orders.length} purchase orders in this workspace</p></div><Package size={20} className="muted" /></div>{orders.length ? <div className="order-list">{orders.map((r) => <article className="order-row" key={r.id}><div className="order-main"><span className="order-icon"><Package size={21} /></span><div><button className="request-link" onClick={() => setModal({ type: "detail", requestId: r.id })}>{r.title}</button><p>{r.orderId} · {r.vendor}</p></div></div><strong className="order-amount">{money(r.amountCents)}</strong><div className="order-progress"><div className="order-steps"><span className="complete"><Check size={12} /></span><i className={["ordered", "received"].includes(r.status) ? "complete" : ""} /><span className={["ordered", "received"].includes(r.status) ? "complete" : ""}><Send size={12} /></span><i className={r.status === "received" ? "complete" : ""} /><span className={r.status === "received" ? "complete" : ""}><Package size={12} /></span></div><small>{r.status === "received" ? "Receipt confirmed" : r.status === "ordered" ? "Dispatched to vendor" : "Awaiting dispatch"}</small></div><Status value={r.status} />{canOperate && r.status !== "received" ? <button className="button button-secondary button-small" disabled={!!busy} onClick={() => void mutate("receive", { orderId: r.orderId }, "Receipt confirmed. Reserved funds have moved to spent.")}><Check size={15} />Simulate receipt</button> : <span className="order-done">{r.status === "received" ? <><CheckCircle2 size={16} />Recorded</> : "Read only"}</span>}</article>)}</div> : <Empty title="Your first order starts with approval" text="Approve a purchase request to reserve its budget and create a purchase order." />}</section>
            <section className="panel dispatch-panel"><div className="panel-header"><div><h2>Dispatch queue</h2><p>Durable delivery, even when a worker needs another try.</p></div><span className="count-pill">{data.outbox.length} jobs</span></div>{data.outbox.length ? <div className="table-scroll"><table className="request-table queue-table"><thead><tr><th>Purchase order</th><th>Delivery state</th><th>Attempts</th><th>Last update</th><th>Action</th></tr></thead><tbody>{data.outbox.map((job) => <tr key={job.id}><td><strong className="mono">{job.orderId}</strong></td><td><Status value={job.status} /></td><td>{job.attempts}</td><td className="job-error">{job.lastError || "No delivery errors"}</td><td>{retryControl(job)}</td></tr>)}</tbody></table></div> : <p className="quiet-empty">No dispatch jobs yet. Approval creates one automatically.</p>}</section>
          </>}
          {view === "activity" && <>
            {pageHead("AUDIT TRAIL", "The full story. Every step.", "A read-only record of requests, decisions, dispatches, and receipts.", <button className="button button-secondary" onClick={() => void load(true)}><RefreshCw size={16} />Refresh</button>)}
            <section className="panel audit-panel"><div className="panel-header"><div><h2>Workspace activity</h2><p>{activity.length} recorded events · America/New_York</p></div><ShieldCheck size={20} className="muted" /></div>{renderActivity(activity, true)}</section>
          </>}
          {view === "lab" && <>
            {pageHead("ENGINEERING, MADE VISIBLE", "Trust is something you can test.", "Run the failure cases behind a dependable purchasing workflow.", <button className="button button-primary" onClick={() => void runLab()} disabled={!!busy || !canOperate}>{busy === "lab" ? <Loader2 className="spin" size={18} /> : <FlaskConical size={18} />}{busy === "lab" ? "Running checks…" : "Run reliability checks"}</button>)}
            {!canOperate && <div className="info-banner"><ShieldCheck size={18} /><span>You can inspect the reliability scenarios as {actor?.name}. Switch to Alex or Niraj to run the checks.</span></div>}
            <div className="lab-hero"><div><span className="lab-tag"><ShieldCheck size={15} />THE $100 BUDGET CHALLENGE</span><h2>Two requests. One budget.<br /><em>No room for a double spend.</em></h2><p>Two $70 requests compete for a $100 budget. Only one may win. Then the worker crashes, a receipt arrives twice, and another organization tries to get in.</p><div className="lab-hero-footer"><span><CheckCircle2 size={16} />Isolated test workspace</span><span><CheckCircle2 size={16} />Real database operations</span></div></div><div className="lab-visual" aria-label="Two $70 requests compete for a $100 budget"><div className="lab-budget"><Wallet size={22} /><span>DEPARTMENT BUDGET</span><strong>$100<span>.00</span></strong></div><div className="lab-branches"><span /><span /></div><div className="lab-requests"><div><FileText size={19} /><span>Request A</span><strong>$70.00</strong></div><div><FileText size={19} /><span>Request B</span><strong>$70.00</strong></div></div><span className="lab-visual-caption">A correct system protects the same $100.</span></div></div>
            <div className="lab-results-header"><div><h2>Reliability checks</h2><p>{lab ? "Results from the most recent run in this session." : "These checks run on demand. No results are assumed."}</p></div>{lab?.checks && <span className={`lab-result-summary ${lab.checks.every((c) => c.passed) ? "passed" : "failed"}`}>{lab.checks.filter((c) => c.passed).length} / {lab.checks.length} passed</span>}</div>
            <section className="panel lab-checks">{(lab?.checks || [{ name: "Concurrent approval", passed: false, detail: "Only one $70 request can reserve funds from a $100 budget." }, { name: "Crash after vendor acceptance", passed: false, detail: "A retry must preserve one vendor order after an interrupted dispatch." }, { name: "Duplicate receipt", passed: false, detail: "Replayed fulfillment moves reserved funds to spent only once." }, { name: "Organization isolation", passed: false, detail: "A request from another organization must remain inaccessible." }]).map((check, i) => <div className="lab-check" key={`${check.name}-${i}`}><span className={`lab-check-icon ${lab ? check.passed ? "passed" : "failed" : ""}`}>{busy === "lab" ? <Loader2 className="spin" size={20} /> : lab ? check.passed ? <CheckCircle2 size={22} /> : <AlertCircle size={22} /> : <ShieldCheck size={21} />}</span><div><h3>{check.name}</h3><p>{check.detail}</p></div><span className={`check-state ${lab ? check.passed ? "passed" : "failed" : ""}`}>{busy === "lab" ? "Running" : lab ? check.passed ? "Passed" : "Failed" : "Not run"}</span></div>)}</section>
            {lab && <details className="lab-evidence"><summary>Inspect recorded run evidence</summary><pre>{JSON.stringify(lab, null, 2)}</pre></details>}
            <p className="lab-evidence"><a href="/recovery">View the PostgreSQL recovery drill and proposed AWS architecture →</a></p>
            <div className="lab-note"><AlertCircle size={17} /><p>These bounded checks demonstrate specific invariants. They do not establish a production SLA or a throughput benchmark. The hosted database is PostgreSQL; vendor delivery is simulated.</p></div>
          </>}
          <footer className="workspace-footer"><span>Thoughtful purchases. Confident decisions.</span><span><ShieldCheck size={13} />Isolated demo · USD · {data.workspace.timezone || "America/New_York"}</span></footer>
        </>}
      </main>
    </div>
    {modal && <Dialog title={modal.type === "create" ? "A new request starts here." : modal.type === "edit" ? "Make this request your own." : modal.type === "approve" ? "Approve this purchase?" : modal.type === "reject" ? "Reject this request?" : modal.type === "help" ? "Meet your purchasing workspace." : modal.type === "reset" ? "Start fresh?" : "Request details"} onClose={() => { if (!busy) { setModal(null); setFormError(""); } }} wide={["create", "edit", "detail", "help"].includes(modal.type)}>
      {["create", "edit"].includes(modal.type) && <form onSubmit={saveDraft} className="request-form"><p className="dialog-intro">Tell your team what you need and why. Save a draft, then submit it when you’re ready.</p><div className="form-grid"><label className="field full-span">Request title<span className="required">*</span><input required minLength={3} maxLength={120} autoFocus placeholder="e.g. MacBook Pro for our new engineer" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label><label className="field">Vendor<span className="required">*</span><input required minLength={2} maxLength={80} placeholder="e.g. Apple" value={draft.vendor} onChange={(e) => setDraft({ ...draft, vendor: e.target.value })} /></label><label className="field">Amount in USD<span className="required">*</span><div className="money-input"><span>$</span><input required inputMode="decimal" placeholder="0.00" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} /></div></label><label className="field">Department<span className="required">*</span><select required value={draft.department} onChange={(e) => setDraft({ ...draft, department: e.target.value })}>{budgets.map((b) => <option key={b.id} value={b.department}>{b.department}</option>)}</select></label><label className="field">Category<select value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })}>{["Equipment", "Software", "Office", "Infrastructure", "Learning", "Research", "Other"].map((c) => <option key={c}>{c}</option>)}</select></label><label className="field full-span">Needed by<span className="required">*</span><input required type="date" value={draft.neededBy} onChange={(e) => setDraft({ ...draft, neededBy: e.target.value })} /></label><label className="field full-span">Why does your team need this?<span className="required">*</span><textarea required rows={3} minLength={10} maxLength={2000} placeholder="A little context helps your approver make a good decision." value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></label></div><div className="form-note"><ShieldCheck size={16} />Your budget is checked when an approver makes a decision.</div>{formError && <div className="form-error" role="alert"><AlertCircle size={17} />{formError}</div>}<div className="dialog-footer"><button type="button" className="button button-secondary" disabled={!!busy} onClick={() => setModal(null)}>Cancel</button><button type="submit" className="button button-primary" disabled={!!busy}>{busy ? <Loader2 className="spin" size={17} /> : <FileText size={17} />}Save draft</button></div></form>}
      {modal.type === "detail" && selected && <div className="request-detail"><div className="detail-title-row"><span className={`vendor-mark vendor-${selected.category?.toLowerCase()}`}>{initials(selected.vendor)}</span><div><span className="small-label">{number(selected)}</span><h3>{selected.title}</h3><p>{selected.vendor}</p></div><Status value={selected.status} /></div><div className="detail-amount"><span>Requested amount</span><strong>{money(selected.amountCents)}</strong><span>USD · One item</span></div><dl className="detail-grid"><div><dt>Requested by</dt><dd><Avatar name={selected.requesterName} small />{selected.requesterName}</dd></div><div><dt>Department</dt><dd>{selected.department}</dd></div><div><dt>Category</dt><dd>{selected.category || "Equipment"}</dd></div><div><dt>Needed by</dt><dd>{date(selected.neededBy)}</dd></div><div><dt>Created</dt><dd>{date(selected.createdAt)}</dd></div><div><dt>Purchase order</dt><dd className="mono">{selected.orderId || "Created after approval"}</dd></div></dl><section className="detail-section"><h4>Business reason</h4><p>{selected.description || "No additional context was provided."}</p></section>{selectedBudget && <div className="detail-budget"><Wallet size={19} /><div><strong>{selected.department} budget</strong><span>{money(selectedBudget.limitCents - selectedBudget.reservedCents - selectedBudget.spentCents)} currently available</span></div><button className="text-button" onClick={() => { setModal(null); navigate("budgets"); }}>View budget</button></div>}<section className="detail-section"><h4>Request timeline</h4>{renderActivity(selectedActivity)}</section>{formError && <div className="form-error" role="alert"><AlertCircle size={17} />{formError}</div>}<div className="dialog-footer">{selected.status === "draft" && selected.requesterId === actor?.id ? <><button className="button button-secondary" disabled={!!busy} onClick={() => openEdit(selected)}>Edit draft</button><button className="button button-primary" disabled={!!busy} onClick={async () => { const result = await mutate("submit", { requestId: selected.id }, "Request submitted. It’s ready for an approver."); if (result) setModal(null); }}>{busy ? <Loader2 className="spin" size={17} /> : <Send size={17} />}Submit for approval</button></> : selected.status === "submitted" && canApprove && selected.requesterId !== actor?.id ? <><button className="button button-danger-outline" onClick={() => { setRejectReason(""); setFormError(""); setModal({ type: "reject", requestId: selected.id }); }}>Reject request</button><button className="button button-primary" onClick={() => { setFormError(""); setModal({ type: "approve", requestId: selected.id }); }}><Check size={17} />Approve request</button></> : <><p className="permission-hint">{selected.status === "draft" ? "Only the requester can edit or submit this draft." : selected.status === "submitted" && selected.requesterId === actor?.id ? "A teammate must approve your request." : selected.status === "submitted" ? "Switch to an approver to make a decision." : "Submitted and approved request values are locked."}</p><button className="button button-secondary" onClick={() => setModal(null)}>Done</button></>}</div></div>}
      {["approve", "reject"].includes(modal.type) && selected && <div className="confirmation-body"><p className="dialog-intro">{modal.type === "approve" ? "This reserves funds and creates a purchase order for the simulated vendor." : "The requester will see this decision in the audit trail. No funds will be reserved."}</p><div className="confirm-request"><span className="small-label">{number(selected)}</span><h3>{selected.title}</h3><div><span>{selected.vendor} · {selected.department}</span><strong>{money(selected.amountCents)}</strong></div></div>{modal.type === "approve" && selectedBudget && <dl className="confirm-balances"><div><dt>Available before approval</dt><dd>{money(selectedBudget.limitCents - selectedBudget.reservedCents - selectedBudget.spentCents)}</dd></div><div><dt>This purchase</dt><dd>− {money(selected.amountCents)}</dd></div><div><dt>Available after approval</dt><dd className={selectedBudget.limitCents - selectedBudget.reservedCents - selectedBudget.spentCents - selected.amountCents < 0 ? "text-danger" : "text-green"}>{money(selectedBudget.limitCents - selectedBudget.reservedCents - selectedBudget.spentCents - selected.amountCents)}</dd></div></dl>}{modal.type === "reject" && <label className="field">Reason for rejection<textarea rows={3} required minLength={5} maxLength={500} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Help your teammate understand this decision." /></label>}{formError && <div className="form-error" role="alert"><AlertCircle size={17} />{formError}</div>}<div className="dialog-footer"><button className="button button-secondary" disabled={!!busy} onClick={() => setModal({ type: "detail", requestId: selected.id })}>Go back</button><button className={`button ${modal.type === "approve" ? "button-primary" : "button-danger"}`} disabled={!!busy || (modal.type === "reject" && rejectReason.trim().length < 5)} onClick={() => void decide(modal.type === "approve" ? "approve" : "reject")}>{busy ? <Loader2 className="spin" size={17} /> : modal.type === "approve" ? <Check size={17} /> : <X size={17} />}{modal.type === "approve" ? "Approve purchase" : "Reject request"}</button></div></div>}
      {modal.type === "help" && <div className="help-body"><p className="dialog-intro">ProcureDesk helps a team request what it needs, approve spending within budget, and trace each purchase through delivery.</p><div className="help-steps"><div><FileText size={22} /><h3>Request</h3><p>As Maya, create a draft and submit it. Submitted amounts and budget choices are frozen.</p></div><div><ShieldCheck size={22} /><h3>Approve</h3><p>As Alex, review another person’s request. Approval atomically reserves funds and creates one purchase order.</p></div><div><Package size={22} /><h3>Receive</h3><p>Dispatch to the simulated vendor, then confirm receipt. Reserved funds become spent exactly once.</p></div></div><section className="help-section"><h3>A safe place to explore</h3><p>Atlas and Nova are fictional organizations in this browser's private demo workspace. Switch between four fictional roles to explore the workflow. These are sample personas, not real colleagues or company accounts. No external account is required.</p></section><section className="help-section"><h3>Your demo data</h3><p>You can return in this browser to continue your saved demo work. Another browser gets a separate workspace. Clearing this site's cookies or allowing its 30-day access to expire loses access to this demo workspace. Keep any exports you want to retain.</p></section><section className="help-section"><h3>Try the failure cases</h3><p>The Reliability lab runs competing approvals, interrupted delivery, duplicate receipt, and organization isolation checks against an isolated fixture. Open the recorded evidence to inspect actual outcomes.</p></section><section className="help-section"><h3>Recover a stopped delivery</h3><p>For a pending job, choose Dispatch next order. If a job is processing, wait for its countdown to finish before choosing Queue for dispatch. Queueing does not send the order; dispatch is a separate step. Dispatch next order sends one eligible job at a time, with older jobs first. Check the purchase-order number and status after each attempt.</p></section><section className="help-section"><h3>A focused first release</h3><p>One item per request. USD only. Monthly department budgets. No real vendor purchases, refunds, tax calculation, split receipts, or cancellation after approval. Finance can inspect balances and the audit trail; budget administration is seeded.</p></section><div className="help-reset"><div><strong>Want a clean starting point?</strong><p>Reset the selected demo organization to its original fixtures.{!canReset && " Switch to the Niraj administrator persona to reset."}</p></div><button className="button button-secondary" disabled={!canReset || !!busy} onClick={() => setModal({ type: "reset" })}><RefreshCw size={16} />Reset demo</button></div><div className="dialog-footer"><button className="button button-primary" onClick={() => setModal(null)}>Back to workspace</button></div></div>}
      {modal.type === "reset" && <div className="confirmation-body"><p className="dialog-intro">Your changes in {data?.workspace.name} will be replaced with the original demo requests, budgets, orders, and activity. This affects only your selected demo organization.</p>{formError && <div className="form-error" role="alert">{formError}</div>}<div className="dialog-footer"><button className="button button-secondary" disabled={!!busy} onClick={() => setModal(null)}>Keep my changes</button><button className="button button-danger" disabled={!!busy || !canReset} onClick={async () => { const r = await mutate("reset", {}, "Demo reset. Your workspace has a fresh start."); if (r) setModal(null); }}>{busy ? <Loader2 className="spin" size={17} /> : <RefreshCw size={17} />}Reset demo</button></div></div>}
      {modal.type === "detail" && !selected && <Empty title="Request unavailable" text="This request is not available in your current organization or persona." />}
    </Dialog>}
    {toast && <div className={`toast ${toast.error ? "toast-error" : ""}`} role={toast.error ? "alert" : "status"}>{toast.error ? <AlertCircle size={19} /> : <CheckCircle2 size={19} />}<span>{toast.message}</span><button aria-label="Dismiss notification" onClick={() => setToast(null)}><X size={17} /></button></div>}
  </div>;
}
