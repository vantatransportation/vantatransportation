import type { Metadata } from "next";
import FleetApplicationForm from "@/components/FleetApplicationForm";

export const metadata: Metadata = {
  title: "Join Our Fleet",
  description: "Apply to join the Vanta Transportation fleet. Tell us about yourself and your vehicle and our team will review your application.",
  alternates: { canonical: "/join-our-fleet" },
};

export default function JoinOurFleet() {
  return (
    <>
      <section className="page-head">
        <div className="container">
          <h1>Join the Vanta Fleet</h1>
          <p className="lede">Join a team committed to professional service, reliability, and exceptional transportation experiences. Tell us about yourself and your vehicle, and our team will review your application.</p>
        </div>
      </section>
      <section className="section">
        <div className="container fleet-page">
          <div>
            <h2 style={{ fontSize: "2rem", marginBottom: "1rem" }}>Apply</h2>
            <FleetApplicationForm />
          </div>
          <aside className="panel-dark fleet-page__aside" aria-labelledby="fa-next">
            <h2 id="fa-next">What happens next</h2>
            <ol className="fleet-page__steps">
              <li>Send your details. It takes about two minutes.</li>
              <li>Our team reviews your application.</li>
              <li>We contact you by phone or email about the next steps.</li>
            </ol>
            <p className="muted">An application is an expression of interest. It does not guarantee acceptance and does not create a driver account.</p>
          </aside>
        </div>
      </section>
    </>
  );
}
