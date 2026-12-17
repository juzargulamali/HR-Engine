import type { DeliveryPlan, DpItem, DpLine } from "../model";
import { EMPTY_EXTRAS, type OsExtras } from "../os";

/** Fictional plan for the Sheet tests: one activation with draft, released and earlier-plan lines, and one empty activation. */
export const ids = {
  p: "11111111-1111-4111-8111-111111111111", i1: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", i2: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
  l1: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1", l2: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2", l3: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3", l4: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4", l5: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5",
  cara: "cccccccc-cccc-4ccc-8ccc-ccccccccccc1", eli: "cccccccc-cccc-4ccc-8ccc-ccccccccccc2", stock: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1",
};
export const line = (o: Partial<DpLine>): DpLine => ({
  id: ids.l1, key: "L0001", section: "hardware", description: "Fictional display", qty: 2, inv_item_id: null, assignee_id: null, assignee_name: null, needed_by: null, notes: null, released_at: null, version: 2,
  task: null, equipment: null, supply_route: "inventory", ...o,
});
export const item = (o: Partial<DpItem>): DpItem => ({ id: ids.i1, key: "D001", zone: "Lobby", title: "Welcome wall", specs: null, owner_id: ids.eli, owner_name: "Eli", needed_by: null, image_file_id: null, released_at: null, version: 3, sort_order: 10, lines: [], qty: null, ...o });
export const plan = (o: Partial<DeliveryPlan> = {}): DeliveryPlan => ({
  rev: 1, can_manage: true, my_sections: [], delegations: [], corrections: [], changes: [],
  items: [
    item({ lines: [
      line({ id: ids.l1, key: "L0001", description: "Fictional display", qty: 2, version: 2 }),
      line({ id: ids.l2, key: "L0002", description: "Released stand", qty: 1, version: 1, released_at: "2027-01-01", equipment: { request_status: "submitted", qty: 1, reserved: 0, dispatched: 0, returned: 0 } }),
      line({ id: ids.l3, key: "L0003", section: "content", description: "Storyboard", qty: null, assignee_id: ids.cara, assignee_name: "Cara", version: 5, supply_route: null }),
      line({ id: ids.l4, key: "L0004", section: "programming", description: "Earlier code", qty: null, version: 1, supply_route: null }),
    ] }),
    item({ id: ids.i2, key: "D002", title: "Gallery", zone: "Hall", lines: [] }),
  ],
  ...o,
});
export const extras = (o: Partial<OsExtras> = {}): OsExtras => ({ ...EMPTY_EXTRAS, ...o });
export const people = [{ id: ids.cara, name: "Cara" }, { id: ids.eli, name: "Eli" }];
export const stock = [{ id: ids.stock, name: "LED panel 55in" }];
