import { eq } from "drizzle-orm";

import { db, type DbOrTx } from "../client";
import { platformStructure } from "../schema";

// One 3D model per project, stored as the app's JSON verbatim.

export type PlatformStructureRow = { structureData: Record<string, unknown> };

export async function getPlatformStructure(
  projectId: number,
  database: DbOrTx = db,
): Promise<PlatformStructureRow | null> {
  const rows = await database
    .select({ structureData: platformStructure.structureData })
    .from(platformStructure)
    .where(eq(platformStructure.projectId, projectId))
    .limit(1);
  return rows[0] ?? null;
}

// save is a full replace; a missing project trips the FK -> 404 upstream
export async function savePlatformStructure(
  projectId: number,
  structureData: Record<string, unknown>,
  database: DbOrTx = db,
): Promise<PlatformStructureRow> {
  const [row] = await database
    .insert(platformStructure)
    .values({ projectId, structureData })
    .onConflictDoUpdate({
      target: platformStructure.projectId,
      set: { structureData, updatedAt: new Date() },
    })
    .returning({ structureData: platformStructure.structureData });
  return row!;
}
