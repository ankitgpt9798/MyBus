/**
 * Removes likes that authors gave their own posts and comments (allowed before COMMUNITY_LIKE_OWN existed), so
 * Popular, Trending and Top contributors only count other people's likes.
 *
 *   npm run community:remove-self-likes -- --dry-run   counts only, nothing is changed
 *   npm run community:remove-self-likes                removes them
 *
 * - For each post or comment liked by its own author: the author is taken out of likedBy and likeCount is set to
 *   the number of likes left; the matching "liked" entry in the activity log (Reaction) is deleted too.
 * - Safe to re-run: once removed, nothing matches any more. Nothing else is changed or deleted.
 * - Uses MONGODB_URI from the environment or backend/.env.
 */
import { connectDb, disconnectDb } from '../config/db';
import { Comment } from '../models/Comment';
import { Post } from '../models/Post';
import { Reaction } from '../models/Reaction';

const dryRun = process.argv.includes('--dry-run');
/** Documents whose own author is in likedBy. */
const SELF_LIKED = { $expr: { $in: ['$author', { $ifNull: ['$likedBy', []] }] } };
/** likedBy without the author, and likeCount matching what is left. */
const WITHOUT_AUTHOR = [
  { $set: { likedBy: { $filter: { input: '$likedBy', cond: { $ne: ['$$this', '$author'] } } } } },
  { $set: { likeCount: { $size: '$likedBy' } } },
];

async function fix(model: typeof Post | typeof Comment, kind: 'post_like' | 'comment_like') {
  const M = model as typeof Post;
  const docs = await M.find(SELF_LIKED).select('author').lean();
  const reactions = docs.length ? await Reaction.countDocuments({ kind, $or: docs.map((d) => ({ target: d._id, user: d.author })) }) : 0;
  if (!dryRun && docs.length) {
    await M.updateMany({ _id: { $in: docs.map((d) => d._id) }, ...SELF_LIKED }, WITHOUT_AUTHOR, { updatePipeline: true });
    await Reaction.deleteMany({ kind, $or: docs.map((d) => ({ target: d._id, user: d.author })) });
  }
  return { docs: docs.length, reactions };
}

async function main(): Promise<void> {
  await connectDb(); // logs the database name only
  console.log(dryRun ? '[self-likes] dry run: nothing is changed' : '[self-likes] removing likes authors gave their own content');
  const posts = await fix(Post, 'post_like');
  const comments = await fix(Comment, 'comment_like');
  const verb = dryRun ? 'would be fixed' : 'fixed';
  console.log(`[self-likes] posts: ${posts.docs} ${verb} (${posts.reactions} activity entries)`);
  console.log(`[self-likes] comments: ${comments.docs} ${verb} (${comments.reactions} activity entries)`);
}

main()
  .catch((err) => {
    console.error('[self-likes] failed', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDb());
