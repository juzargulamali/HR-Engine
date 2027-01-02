// A LOCAL stand-in for the provider side of external sharing: an in-memory copy store and a link store that behave like the Microsoft calls used by external-share.ts, with switches to lose an answer after the
// work was done. It contacts nothing. It is used by the tests and, only when explicitly switched on in a non-hosted environment, by the app's share actions (see share-runtime.ts).
import { CloudError, type CloudFilePort } from "./types";
import type { Inspected, SharePort } from "./external-share";

export type LoseReply = "createLink" | "grant" | "inspect" | null;
type Link = { item: string; recipients: string[]; expiresAt: string; roles: string[]; address: string };

export class SimulatedShares {
  links = new Map<string, Link>();
  copies = 0;
  invitations: { ref: string; recipient: string }[] = [];
  /** Do the work, then throw as if the answer never came back. One-shot: cleared after it fires. */
  loseNext: LoseReply = null;
  private n = 0;
  private maybeLose(step: Exclude<LoseReply, null>) { if (this.loseNext === step) { this.loseNext = null; throw new CloudError("timeout", "lost answer"); } }

  files: CloudFilePort = {
    startCopy: async () => { this.copies++; return { monitor: `m${this.copies}` }; },
    getCopyStatus: async () => ({ state: "completed", resultItemId: `copy-${this.copies}` }),
  } as unknown as CloudFilePort;

  share: SharePort = {
    createLink: async (item, a) => {
      const id = `perm-${++this.n}`; const ref = `${item}|${id}`;
      this.links.set(ref, { item, recipients: [], expiresAt: a.expiresAt, roles: ["read"], address: `https://share.example.invalid/${id}` });
      this.maybeLose("createLink");
      return { ref, address: this.links.get(ref)!.address };
    },
    grant: async (ref, recipient) => {
      const l = this.links.get(ref); if (!l) throw new CloudError("not_found", "gone");
      l.recipients.push(recipient); this.invitations.push({ ref, recipient });
      this.maybeLose("grant");
    },
    inspect: async (ref): Promise<Inspected> => {
      this.maybeLose("inspect");
      const l = this.links.get(ref);
      return l ? { exists: true, recipients: [...l.recipients], expiresAt: l.expiresAt, roles: l.roles, anonymous: false, organisationWide: false, address: l.address } : { exists: false, recipients: [], expiresAt: null, roles: [], anonymous: false, organisationWide: false };
    },
    list: async (item) => [...this.links.entries()].filter(([, l]) => l.item === item).map(([r]) => r),
    revoke: async (ref) => { this.links.delete(ref); },
  };
  active() { return [...this.links.keys()]; }
}
