/**
 * Names the release that is live, so that a tab that stayed open can tell
 * whether it is older (components/FreshFigures.tsx). Made once per build.
 */
export const dynamic = "force-static";

export function GET() {
  return new Response(process.env.NEXT_PUBLIC_BUILD_ID);
}
