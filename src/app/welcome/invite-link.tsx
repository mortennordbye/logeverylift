"use client";

import { inviteHref } from "@/lib/utils/invite-href";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { ComponentProps } from "react";

/** A link on /welcome that carries the page's invite query along (inviteHref). */
export function InviteLink({ href, ...props }: ComponentProps<typeof Link> & { href: string }) {
  const params = useSearchParams();
  return <Link href={inviteHref(href, params)} {...props} />;
}

/** The same as a plain link, which loads the page in full (LanguageLink in welcome-content.tsx). */
export function InviteAnchor({ href, ...props }: ComponentProps<"a"> & { href: string }) {
  const params = useSearchParams();
  return <a href={inviteHref(href, params)} {...props} />;
}
