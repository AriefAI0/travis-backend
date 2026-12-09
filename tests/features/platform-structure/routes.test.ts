import { beforeAll, beforeEach, afterAll, describe, expect, it } from "bun:test";

import { appFor } from "../../helpers/app";
import { createTestUser } from "../../helpers/auth";
import {
  closeTestDatabase,
  ensureTestDatabase,
  testDb,
  testOrgId,
  truncateTestDatabase,
} from "../../helpers/db";
import { json } from "../../helpers/json";
import * as schema from "../../../src/db/schema";
import { platformStructureRoutes } from "../../../src/features/platform-structure/routes";

const app = appFor(testDb, platformStructureRoutes);

let adminToken = "";

// one project row is all this suite needs; display_number is per-org
const seedProject = async () => {
  const rows = await testDb
    .insert(schema.project)
    .values({ organizationId: testOrgId, displayNumber: 1, title: "Alpha" })
    .returning();
  return rows[0]!.projectId;
};

// every request carries the Admin token minted in beforeEach
const authRequest = (path: string, init: RequestInit = {}) =>
  app.request(path, {
    ...init,
    headers: {
      ...((init.headers ?? {}) as Record<string, string>),
      authorization: `Bearer ${adminToken}`,
    },
  });

const put = (path: string, body: unknown) =>
  authRequest(path, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const model = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: 18,
  nodes: [
    { id: "101", x: 0, y: 0, z: -20 },
    { id: "105", x: 6, y: 6, z: -20 },
  ],
  members: [
    {
      id: "101-105",
      from: "101",
      to: "105",
      type: "VEM",
      diameter: 0.9,
      databaseComponentId: "101 - 105",
      anodes: [{ id: "A1", position: "TOP" }],
    },
  ],
  conductors: [{ id: "CG-01", rows: 1, columns: 2 }],
  ...extra,
});

describe("platform structure routes", () => {
  beforeAll(ensureTestDatabase);
  afterAll(closeTestDatabase);

  beforeEach(async () => {
    await truncateTestDatabase();
    adminToken = (await createTestUser({ preset: "Admin" })).token;
  });

  it("GET on a project without a model is 404", async () => {
    const projectId = await seedProject();
    const res = await authRequest(`/api/v1/projects/${projectId}/structure`);
    expect(res.status).toBe(404);
    expect((await json(res)).code).toBe("not_found");
  });

  it("PUT > GET round-trip keeps unknown keys", async () => {
    const projectId = await seedProject();
    const saved = await put(`/api/v1/projects/${projectId}/structure`, model());
    expect(saved.status).toBe(200);

    const got = await json(await authRequest(`/api/v1/projects/${projectId}/structure`));
    expect(got.ok).toBe(true);
    expect(got.data.schemaVersion).toBe(18);
    expect(got.data.members[0].databaseComponentId).toBe("101 - 105");
    expect(got.data.members[0].anodes).toEqual([{ id: "A1", position: "TOP" }]);
    expect(got.data.conductors).toEqual([{ id: "CG-01", rows: 1, columns: 2 }]);
  });

  it("PUT replaces the previous model instead of merging", async () => {
    const projectId = await seedProject();
    await put(`/api/v1/projects/${projectId}/structure`, model());
    await put(`/api/v1/projects/${projectId}/structure`, model({ members: [] }));

    const got = await json(await authRequest(`/api/v1/projects/${projectId}/structure`));
    expect(got.data.members).toEqual([]);
  });

  it("PUT rejects a node without finite coordinates", async () => {
    const projectId = await seedProject();
    const res = await put(`/api/v1/projects/${projectId}/structure`, {
      nodes: [{ id: "101", x: "zero", y: 0, z: 0 }],
      members: [],
    });
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe("validation_error");
  });

  it("PUT for a missing project is 404", async () => {
    const res = await put("/api/v1/projects/9999/structure", model());
    expect(res.status).toBe(404);
  });
});
