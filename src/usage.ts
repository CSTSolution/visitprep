import { addDoc, collection, doc, getDocs, limit, orderBy, query, runTransaction, serverTimestamp } from "firebase/firestore";
import { db } from "./firebase";
import type { VisitBrief } from "./ai";

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Per-user daily cap on cloud briefs. The Firestore rules only allow this counter to
 * go up by one per write and reject anything above the hard ceiling, so a client
 * cannot reset it within a day.
 */
export async function takeCloudCredit(uid: string, dailyCap: number): Promise<number> {
  const ref = doc(db(), "visitprep_usage", uid);
  return runTransaction(db(), async (tx) => {
    const snap = await tx.get(ref);
    const day = today();
    const prev = snap.exists() && snap.data().day === day ? (snap.data().count as number) : 0;
    if (prev >= dailyCap) throw new Error(`Daily limit reached (${dailyCap} briefs). Try again tomorrow.`);
    tx.set(ref, { day, count: prev + 1, updatedAt: serverTimestamp() });
    return dailyCap - prev - 1;
  });
}

/** Opt-in history. Only the redacted brief is stored, never the originals. */
export async function saveRedactedBrief(uid: string, brief: VisitBrief, language: string): Promise<void> {
  await addDoc(collection(db(), "visitprep_users", uid, "briefs"), { brief, language, createdAt: serverTimestamp() });
}

export async function listRedactedBriefs(uid: string): Promise<Array<{ id: string; brief: VisitBrief; language: string }>> {
  const q = query(collection(db(), "visitprep_users", uid, "briefs"), orderBy("createdAt", "desc"), limit(10));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as { brief: VisitBrief; language: string }) }));
}
