import { signOut } from "@/lib/actions/auth";
import { Button } from "@/components/ui/button";
import { AuthPageShell } from "./auth-page-shell";

/**
 * What a signed-in person sees once the database says their account is no longer active (their access cutoff was reached, or the account was suspended or deactivated): no menu, no
 * page content, one sentence and a way to sign out. It gives no reason and no dates: those belong to HR, not to a screen anyone holding the device can read.
 */
export function AccessEnded() {
  return (
    <AuthPageShell title="Your access has ended" subtitle="This account can no longer use the system.">
      <div className="space-y-4 text-sm" data-testid="access-ended">
        <p>Nothing you were working on in this window has been saved since access ended. If you think this is a mistake, contact HR or a System Administrator.</p>
        <form action={signOut}>
          <Button type="submit" className="w-full">Sign out</Button>
        </form>
      </div>
    </AuthPageShell>
  );
}
