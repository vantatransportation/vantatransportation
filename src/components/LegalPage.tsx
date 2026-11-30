import Link from "next/link";
import { LEGAL_LAST_REVIEWED, LEGAL_OWNER_APPROVED, type LegalDoc } from "@/lib/legal-content";

/** Renders a LegalDoc inside the normal site layout. Shared by /privacy-policy and /terms. */
export default function LegalPage({ doc }: { doc: LegalDoc }) {
  return (
    <>
      <section className="page-head">
        <div className="container">
          <h1>{doc.title}</h1>
          <p className="lede">{doc.intro}</p>
          {LEGAL_OWNER_APPROVED && LEGAL_LAST_REVIEWED && <p className="muted">Last updated: {LEGAL_LAST_REVIEWED}</p>}
        </div>
      </section>
      <section className="section">
        <div className="container legal">
          {!LEGAL_OWNER_APPROVED && (
            <div className="notice legal__draft" role="note">
              <strong>Draft pending owner review.</strong> This page has not yet been approved for publication. Items marked &ldquo;Owner to confirm&rdquo; below are decisions only the business owner can make, and no wording here should be relied on as final legal text.
            </div>
          )}
          <nav className="legal__toc" aria-label={`${doc.title} contents`}>
            <h2 className="legal__toc-title">On this page</h2>
            <ol>{doc.sections.map((s) => <li key={s.id}><a href={`#${s.id}`}>{s.heading}</a></li>)}</ol>
          </nav>
          <div className="legal__body">
            {doc.sections.map((s) => (
              <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`} className="legal__section">
                <h2 id={`${s.id}-h`}>{s.heading}</h2>
                {s.paragraphs?.map((p, i) => <p key={i}>{p}</p>)}
                {s.bullets && <ul>{s.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>}
                {s.ownerReview && !LEGAL_OWNER_APPROVED && <p className="legal__review"><strong>Owner to confirm:</strong> {s.ownerReview}</p>}
              </section>
            ))}
            <p className="muted legal__other">
              {doc.slug === "terms" ? <>See also our <Link href="/privacy-policy">Privacy Policy</Link>.</> : <>See also our <Link href="/terms">Terms &amp; Conditions</Link>.</>}
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
