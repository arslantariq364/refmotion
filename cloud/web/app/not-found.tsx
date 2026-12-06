import Link from "next/link";

export default function NotFound() {
  return (
    <div className="page narrow stack-m">
      <h1>That page isn't here</h1>
      <p className="lede">The link may be mistyped, or the video may have been removed.</p>
      <div className="actions">
        <Link href="/" className="btn btn-primary">
          Make a video
        </Link>
      </div>
    </div>
  );
}
