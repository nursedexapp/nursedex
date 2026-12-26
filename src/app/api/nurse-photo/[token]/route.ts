import { NextResponse } from "next/server";
import { signPublicPhoto, type PublicPhoto } from "@/lib/profile/photos";
import { decodePhotoToken } from "@/lib/profile/photo-token";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await params;

  const path = decodePhotoToken(token);
  if (!path) {
    return new NextResponse(null, { status: 400 });
  }

  let photo: PublicPhoto;
  try {
    photo = await signPublicPhoto(path);
  } catch (e) {
    console.error(
      `Could not sign nurse photo ${path}:`,
      e instanceof Error ? e.message : e,
    );
    return new NextResponse(null, { status: 502 });
  }

  if (photo.kind === "missing") {
    return new NextResponse(null, { status: 404 });
  }
  if (photo.kind === "refused") {
    console.error(
      `Could not sign nurse photo ${path}:`,
      `refused by ${photo.by}`,
    );
    return new NextResponse(null, { status: 502 });
  }

  const res = NextResponse.redirect(photo.url, 307);
  res.headers.set("Cache-Control", "public, max-age=3600, s-maxage=3600");
  return res;
}
