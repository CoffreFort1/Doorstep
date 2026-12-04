import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { SESSION_COOKIE, getSessionUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await getSessionUser((await cookies()).get(SESSION_COOKIE)?.value);
  if (user?.role === "broker" && user.mfaPassed) redirect("/broker");
  if (user?.role === "person") redirect("/my");
  redirect("/login");
}
