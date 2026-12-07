import assert from "node:assert/strict";
import { it } from "node:test";
import { POST as shareExpense } from "../app/api/households/shared-expenses/route";
import { DELETE as removeMember } from "../app/api/households/members/[id]/route";
import { GET as previewInvite } from "../app/api/invites/[token]/route";
import { POST as acceptInvite } from "../app/api/invites/[token]/accept/route";

it("returns Gone from retired collaboration endpoints", () => {
  for (const handler of [shareExpense, removeMember, previewInvite, acceptInvite]) {
    assert.equal(handler().status, 410);
  }
});
