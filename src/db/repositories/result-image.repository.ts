import { and, asc, eq, inArray } from "drizzle-orm";

import { db, type DbOrTx } from "../client";
import { resultImage } from "../schema";

export const createResultImageRecord = async (
  data: typeof resultImage.$inferInsert,
  database: DbOrTx = db,
) => {
  const createdResultImages = await database
    .insert(resultImage)
    .values(data)
    .returning();

  return createdResultImages[0] ?? null;
};

// ordinary reads never see a pending or rejected upload
const readyOnly = eq(resultImage.status, "ready");

export const listResultImageRecords = async (database: DbOrTx = db) =>
  database.query.resultImage.findMany({
    where: readyOnly,
    orderBy: asc(resultImage.imageId),
  });

export const findResultImageById = async (
  imageId: number,
  database: DbOrTx = db,
) =>
  (await database.query.resultImage.findFirst({
    where: eq(resultImage.imageId, imageId),
  })) ?? null;

export const listResultImageRecordsByResultId = async (
  resultId: number,
  database: DbOrTx = db,
) =>
  database.query.resultImage.findMany({
    where: and(eq(resultImage.resultId, resultId), readyOnly),
    orderBy: asc(resultImage.imageId),
  });

/** Batched image fetch across many results (kills the sidebar/playback N+1). */
// Every image row, any status: the draft dialog lists them all.
export const listAllResultImageRecordsByResultId = async (
  resultId: number,
  database: DbOrTx = db,
) =>
  database.query.resultImage.findMany({
    where: eq(resultImage.resultId, resultId),
    orderBy: asc(resultImage.imageId),
  });

// Pending evidence only: what the resume card must re-upload.
export const listPendingResultImagesByResultId = async (
  resultId: number,
  database: DbOrTx = db,
) =>
  database.query.resultImage.findMany({
    where: and(eq(resultImage.resultId, resultId), eq(resultImage.status, "pending")),
    orderBy: asc(resultImage.imageId),
  });

export const listResultImageRecordsByResultIds = async (
  resultIds: number[],
  database: DbOrTx = db,
) => {
  if (resultIds.length === 0) {
    return [];
  }

  return database.query.resultImage.findMany({
    where: and(inArray(resultImage.resultId, resultIds), readyOnly),
    orderBy: [asc(resultImage.resultId), asc(resultImage.imageId)],
  });
};

// sidebar pending flag: which results still have an unfinished image upload
export const listPendingImageResultIds = async (
  resultIds: number[],
  database: DbOrTx = db,
): Promise<number[]> => {
  if (resultIds.length === 0) {
    return [];
  }

  const rows = await database
    .selectDistinct({ resultId: resultImage.resultId })
    .from(resultImage)
    .where(
      and(inArray(resultImage.resultId, resultIds), eq(resultImage.status, "pending")),
    );

  return rows.map((row) => row.resultId);
};

export const updateResultImageById = async (
  imageId: number,
  data: Partial<typeof resultImage.$inferInsert>,
  database: DbOrTx = db,
) => {
  const updatedResultImages = await database
    .update(resultImage)
    .set(data)
    .where(eq(resultImage.imageId, imageId))
    .returning();

  return updatedResultImages[0] ?? null;
};

export const deleteResultImageById = async (
  imageId: number,
  database: DbOrTx = db,
) => {
  const deletedResultImages = await database
    .delete(resultImage)
    .where(eq(resultImage.imageId, imageId))
    .returning();

  return deletedResultImages[0] ?? null;
};
