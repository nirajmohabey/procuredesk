import type { Metadata } from "next";
import Link from "next/link";
import evidence from "../../public/recovery-evidence.json";
import styles from "./recovery.module.css";

export const metadata: Metadata = {
  title: "Purchase recovery drill | ProcureDesk",
  description: "Follow a recorded PostgreSQL recovery drill from two competing purchases through a worker interruption, database restore and duplicate receipt.",
  alternates: { canonical: "https://procuredesk-xi.vercel.app/recovery" },
};
const usd = (cents: number) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const repo = "https://github.com/nirajmohabey/procuredesk";
const evidenceLinks = [
  ["architecture", repo + "/blob/main/docs/aws-architecture.md", "Architecture and diagram"],
  ["ci_results", repo + "/actions/workflows/ci.yml", "CI results"],
  ["recorded_run", "/recovery-evidence.json", "Recorded run (JSON)"],
  ["release", repo + "/releases/tag/aws-recovery-v1", "Release and worker rollback evidence"],
];

export default function RecoveryReport() {
  const { checkpoint, settlement, fixture, restore } = evidence;
  const rows = [
    ["Purchase orders", checkpoint.purchase_orders, settlement.purchase_orders],
    ["Supplier orders", checkpoint.vendor_orders, settlement.vendor_orders],
    ["Receipts recorded", checkpoint.receipts, settlement.receipts],
    ["Budget reserved", usd(checkpoint.reserved_cents), usd(settlement.reserved_cents)],
    ["Budget spent", usd(checkpoint.spent_cents), usd(settlement.spent_cents)],
  ];
  return <main className={styles.report}>
    <nav aria-label="Breadcrumb"><Link href="/">ProcureDesk</Link><span aria-hidden="true"> / </span> Reliability lab</nav>
    <header>
      <p className={styles.kicker}>Purchase recovery drill</p>
      <h1>One purchase after a worker interruption</h1>
      <p>Two purchase requests competed for funds. Each requested {usd(checkpoint.reserved_cents)} from a {usd(checkpoint.limit_cents)} budget.
        The dispatch worker stopped after the simulated supplier accepted the winning order.
        This recorded run follows that order through a database restore and a duplicate receipt.</p>
      <Link className={styles.action} href="/?view=lab">Run the live purchasing checks <span aria-hidden="true">→</span></Link>
    </header>
    <section aria-labelledby="ledger-heading">
      <h2 id="ledger-heading">What finance saw</h2>
      <table><caption>Ledger for the winning purchase in the PostgreSQL fixture</caption>
        <thead><tr><th scope="col">Measure</th><th scope="col">At interruption</th><th scope="col">After replay</th></tr></thead>
        <tbody>{rows.map(([label, before, after]) => <tr key={label}><th scope="row">{label}</th><td>{before}</td><td>{after}</td></tr>)}</tbody>
      </table>
    </section>
    <section aria-labelledby="replay-heading">
      <h2 id="replay-heading">How the purchase recovered</h2>
      <ol>
        <li><strong>Competing approvals.</strong> {fixture.approved} of {fixture.competingRequests} requests reserved funds. The other exceeded the available budget.</li>
        <li><strong>Interrupted dispatch.</strong> The supplier recorded the order. The worker left its queue entry open before acknowledging delivery.</li>
        <li><strong>Database restore.</strong> A PostgreSQL backup taken at that boundary was restored into a second, empty database. Creating it, restoring the fixture and checking its ledger took {restore.milliseconds} ms in this run.</li>
        <li><strong>Duplicate delivery.</strong> The restored database regenerated the dispatch message from its own queue. After the worker lease expired, both databases processed the retried dispatch and two identical signed receipts. Each finished with {settlement.receipts} receipt and {usd(settlement.spent_cents)} spent.</li>
      </ol>
      <p className={styles.note}>This is a synthetic fixture with a simulated worker interruption. The restore time describes this small database on the test machine.</p>
    </section>
    <section aria-labelledby="design-heading">
      <h2 id="design-heading">Proposed AWS deployment</h2>
      <p>The Terraform design maps the purchasing database to private Amazon RDS for PostgreSQL and delivery to SQS and Lambda. CloudWatch monitors the worker and dead-letter queue. The drill runs locally with PostgreSQL and the same dispatch code. Terraform checks use a mocked AWS provider.</p>
      <div className={styles.links}>
        {evidenceLinks.map(([action, href, label]) => (
          <a key={action} data-demo-action={action} href={href} target="_blank" rel="noopener noreferrer">
            {label}<span className="sr-only"> (opens in a new tab)</span>
          </a>
        ))}
      </div>
    </section>
    <footer>Recorded <time dateTime={evidence.checkedAt}>{evidence.checkedAt.slice(0, 10)}</time> UTC · PostgreSQL {evidence.postgresVersion.split(" ")[0]}</footer>
  </main>;
}
