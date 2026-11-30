import Image from "next/image";
import Link from "next/link";
import VehiclePhoto from "./VehiclePhoto";
import { hasRealPhoto } from "@/lib/vehicle-photo";

/**
 * Recruitment band shown immediately before the footer. The picture is a vehicle photo the business already manages (Cloudinary,
 * via the fleet data); if there is none, or it cannot load, a branded panel is shown instead, so the home page never breaks.
 */
export default function FleetJoinSection({ photo, photoName }: { photo?: string | null; photoName?: string }) {
  return (
    <section className="section section--charcoal fleetjoin" id="join-our-fleet" aria-labelledby="fleetjoin-title">
      <div className="container">
        <div className="family__card fleetjoin__card">
          <div className="family__media fleetjoin__media">
            {hasRealPhoto(photo) ? (
              <VehiclePhoto src={photo} name={photoName || "A Vanta chauffeured vehicle"} width={1200} height={750} sizes="(max-width: 860px) 92vw, 560px" />
            ) : (
              <div className="family__fallback" aria-hidden="true"><Image src="/brand/vanta-mark.svg" alt="" width={240} height={150} /></div>
            )}
          </div>
          <div className="family__text fleetjoin__text">
            <p className="fleetjoin__eyebrow">Drive with Vanta</p>
            <h2 id="fleetjoin-title" className="family__title">Join the Vanta Fleet</h2>
            <p className="family__body">Join a team committed to professional service, reliability, and exceptional transportation experiences. Tell us about yourself and your vehicle, and our team will review your application.</p>
            <p><Link href="/join-our-fleet" className="btn btn--primary">Apply to Join Our Fleet</Link></p>
            <p className="fleetjoin__note">Applying does not guarantee acceptance.</p>
          </div>
        </div>
      </div>
    </section>
  );
}
