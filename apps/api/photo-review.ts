import { z } from 'zod';
import { photoReasons } from '../../packages/shared/photo-review.js';
import { db, logActivity, notify } from './db.js';
import { HttpError, nowIso } from './util.js';
import { workspaceId } from './workspace-context.js';

export const photoDecision = z.object({
  photo: z.string().min(1).max(255),
  decision: z.enum(['APPROVE','REJECT']),
  reason: z.enum(photoReasons).optional(),
  note: z.string().trim().max(180).default(''),
}).refine(b=>b.decision!=='REJECT' || (b.reason && (b.reason!=='Other'||b.note.length>0)),
  'Select a rejection reason and explain it if you choose Other.');

// Called in the photo upload/removal transaction, with the student user locked.
// A null review belongs to the existing self-registration or legacy flow.
export async function resetPhotoReview(id:number) {
  await db.run(`UPDATE students SET photo_review='PENDING',photo_reason=NULL,photo_reviewed_by=NULL,photo_reviewed_at=NULL
    WHERE workspace_id=? AND user_id=? AND photo_review IS NOT NULL`,[workspaceId(),id]);
}

export async function reviewPhoto(id:number, reviewer:number, input:z.output<typeof photoDecision>){
  await db.tx(async()=>{
    await db.lockRow('users',id);
    const s=await db.get(`SELECT s.id_card_no,s.status,s.claimable,s.complete_profile,s.photo_review,u.active,u.photo
      FROM students s JOIN users u ON s.user_id=u.id WHERE s.workspace_id=? AND s.user_id=? AND s.kind!='WALKIN'`,[workspaceId(),id]);
    if(!s)throw new HttpError(404,'Student not found.');
    if(!s.active||s.status!=='ACTIVE'||s.claimable||s.complete_profile)
      throw new HttpError(409,'The student must finish registration and have an active account.');
    if(s.photo_review!=='PENDING'||s.photo!==input.photo)
      throw new HttpError(409,'The photo or its review has changed. Refresh the student details.');
    const approved=input.decision==='APPROVE';
    const reason=approved?null:[input.reason,input.note].filter(Boolean).join(' — ');
    await db.run(`UPDATE students SET photo_review=?,photo_reason=?,photo_reviewed_by=?,photo_reviewed_at=?
      WHERE workspace_id=? AND user_id=?`,[approved?'APPROVED':'REJECTED',reason,reviewer,nowIso(),workspaceId(),id]);
    await logActivity(reviewer,approved?'STUDENT_PHOTO_APPROVED':'STUDENT_PHOTO_REJECTED','student',s.id_card_no,reason??'Photo and student details checked');
    await notify(id,approved?'Profile photo approved':'New profile photo required',
      approved?'Your photo and ID details have been checked.':reason+'. Upload a clear photo in Profile and show your ID at the counter.');
  });
}
