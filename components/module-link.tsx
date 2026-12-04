import type { ReactNode } from "react";
import { getSessionProfile } from "@/lib/auth/session";
import { can, type Permission } from "@/lib/permissions/policies";

export async function ModuleLink({
  permission,
  href,
  children,
}: {
  permission: Permission;
  href: string;
  children: ReactNode;
}) {
  const profile = await getSessionProfile();
  if (!profile || profile.status !== "active" || !can(profile.role, permission)) {
    return <span>{children}</span>;
  }
  return (
    <a className="text-eq-navy underline" href={href}>
      {children}
    </a>
  );
}
