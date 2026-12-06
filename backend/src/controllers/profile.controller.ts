import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import { Comment } from '../models/Comment';
import { Post } from '../models/Post';
import { Reaction } from '../models/Reaction';
import { Review } from '../models/Review';
import { User } from '../models/User';
import { PostLean, excerpt, hiddenIds, viewPost, visibleCommentFilter } from '../services/community.service';
import { displayName, reviewerStats } from '../services/review.service';
import { badRequest, notFound } from '../utils/AppError';
import { isObjectId } from '../utils/validate';

/**
 * Public profiles (R1): display name, badges, stats and the user's visible posts, comments, reviews and activity.
 * Never an email. The owner also sees their own hidden / removed items, marked with their status.
 */

type Id = Types.ObjectId;
type RouteRef = { _id: Id; from: string; to: string } | null;
type PostRef = { _id: Id; title: string; status?: string; author?: unknown } | null;

const paging = (req: Request) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(30, Math.max(1, Number(req.query.limit) || 10));
  return { page, limit, skip: (page - 1) * limit };
};
/** Newest first, ties broken by id: the order the profile tabs and the activity timeline page through. */
const NEWEST = { createdAt: -1, _id: -1 } as const;
const routeView = (r: RouteRef) => (r ? { id: String(r._id), from: r.from, to: r.to } : null);
const postRef = (p: PostRef) => (p ? { id: String(p._id), title: p.title } : null);
const visiblePostRef = (p: PostRef, uid: Id) => (p && (p.status === 'visible' || String(p.author) === String(uid)) ? postRef(p) : null);

async function loadProfile(req: Request) {
  if (!isObjectId(req.params.id)) throw notFound('USER_NOT_FOUND', 'User not found');
  const user = await User.findById(req.params.id).select('name emailVerified createdAt').lean();
  if (!user) throw notFound('USER_NOT_FOUND', 'User not found');
  const viewer = req.user ? String(req.user._id) : null;
  return { user, viewer, own: viewer === String(user._id) };
}

/** GET /users/:id/profile */
export async function profile(req: Request, res: Response) {
  const { user, own } = await loadProfile(req);
  const hidden = await hiddenIds();
  type Sum = { n: number; likes: number }[];
  const [posts, comments, reviews]: [Sum, Sum, Awaited<ReturnType<typeof reviewerStats>>] = await Promise.all([
    Post.aggregate([{ $match: { author: user._id, status: 'visible' as const } }, { $group: { _id: null, n: { $sum: 1 }, likes: { $sum: '$likeCount' } } }]),
    Comment.aggregate([{ $match: { author: user._id, ...visibleCommentFilter(hidden) } }, { $group: { _id: null, n: { $sum: 1 }, likes: { $sum: '$likeCount' } } }]),
    reviewerStats([user._id]),
  ]);
  const rs = reviews.get(String(user._id));
  // Your own profile lists all your posts, comments and reviews (also hidden ones, with a notice): count those.
  const [ownPosts, ownComments, ownReviews] = own
    ? await Promise.all([Post.countDocuments({ author: user._id }), Comment.countDocuments({ author: user._id }), Review.countDocuments({ user: user._id })])
    : [null, null, null];
  res.json({
    user: { id: String(user._id), name: displayName(user.name), memberSince: user.createdAt, verified: !!user.emailVerified, trustedReviewer: rs?.trusted ?? false },
    stats: {
      posts: ownPosts ?? posts[0]?.n ?? 0,
      comments: ownComments ?? comments[0]?.n ?? 0,
      likesReceived: (posts[0]?.likes ?? 0) + (comments[0]?.likes ?? 0),
      reviews: ownReviews ?? rs?.reviews ?? 0,
      helpfulReceived: rs?.helpful ?? 0,
    },
    own,
  });
}

/** GET /users/:id/posts?page */
export async function posts(req: Request, res: Response) {
  const { user, viewer, own } = await loadProfile(req);
  const { page, limit, skip } = paging(req);
  const filter = own ? { author: user._id } : { author: user._id, status: 'visible' as const };
  const [rows, total] = await Promise.all([
    Post.find(filter)
      .sort(NEWEST)
      .skip(skip)
      .limit(limit)
      .populate([
        { path: 'author', select: 'name' },
        { path: 'route', select: 'from to' },
      ])
      .lean(),
    Post.countDocuments(filter),
  ]);
  res.json({ posts: rows.map((p) => viewPost(p as unknown as PostLean, viewer, false)), total, page, limit });
}

/** GET /users/:id/comments?page: each with the post it belongs to. */
export async function comments(req: Request, res: Response) {
  const { user, own } = await loadProfile(req);
  const { page, limit, skip } = paging(req);
  const filter = own ? { author: user._id } : { author: user._id, ...visibleCommentFilter(await hiddenIds()) };
  const [rows, total] = await Promise.all([
    Comment.find(filter).sort(NEWEST).skip(skip).limit(limit).populate('post', 'title status author').lean(),
    Comment.countDocuments(filter),
  ]);
  res.json({
    comments: rows.map((c) => ({
      id: String(c._id),
      body: excerpt(c.body, 280),
      reply: !!c.parent,
      likeCount: c.likeCount,
      status: c.status,
      post: visiblePostRef(c.post as unknown as PostRef, user._id),
      createdAt: c.createdAt,
    })),
    total,
    page,
    limit,
  });
}

/** GET /users/:id/reviews?page: each with the route it is about. */
export async function reviews(req: Request, res: Response) {
  const { user, own } = await loadProfile(req);
  const { page, limit, skip } = paging(req);
  const filter = own ? { user: user._id } : { user: user._id, status: 'visible' as const };
  const [rows, total] = await Promise.all([
    Review.find(filter).sort(NEWEST).skip(skip).limit(limit).populate('route', 'from to').lean(),
    Review.countDocuments(filter),
  ]);
  res.json({
    reviews: rows.map((r) => ({
      id: String(r._id),
      rating: r.rating,
      text: excerpt(r.text, 300),
      helpfulCount: r.helpfulCount,
      status: r.status,
      route: routeView(r.route as unknown as RouteRef),
      createdAt: r.createdAt,
    })),
    total,
    page,
    limit,
  });
}

/** Pages of the activity timeline read in one request at most, when filtered-out items leave a page empty. */
const MAX_EMPTY_PAGES = 10;

type Cursor = { at: Date; id: string };
/** Strictly before the cursor in (time, id) order; a cursor without an id (older clients) compares by time only. */
const beforeCursor = (c: Cursor | null) =>
  !c ? {} : c.id ? { $or: [{ createdAt: { $lt: c.at } }, { createdAt: c.at, _id: { $lt: new Types.ObjectId(c.id) } }] } : { createdAt: { $lt: c.at } };
const newer = (a: Cursor, b: Cursor) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * GET /users/:id/activity?before=<ISO date>&beforeId=<id>&limit=15
 * Posts, comments, reviews, likes given and helpful votes, newest first (ties by id). Each source is read up to
 * `limit` items before the cursor; only items not older than the oldest item of a full source are returned, so
 * nothing is skipped or repeated between pages, also for items in the same millisecond. Likes and votes are shown
 * only while the content they point to is visible; a page left empty by that is skipped (the next one is read).
 */
export async function activity(req: Request, res: Response) {
  const { user, own } = await loadProfile(req);
  const limit = Math.min(30, Math.max(1, Number(req.query.limit) || 15));
  const before = req.query.before ? new Date(String(req.query.before)) : null;
  if (before && Number.isNaN(before.getTime())) throw badRequest('VALIDATION_ERROR', 'Invalid input', [{ field: 'before', rule: 'date' }]);
  const beforeId = req.query.beforeId === undefined ? '' : String(req.query.beforeId);
  if (beforeId && !isObjectId(beforeId)) throw badRequest('VALIDATION_ERROR', 'Invalid input', [{ field: 'beforeId', rule: 'invalid' }]);
  const hidden = await hiddenIds();
  let cursor: Cursor | null = before ? { at: before, id: beforeId } : null;
  for (let round = 0; ; round++) {
    const page = await activityPage(user._id, own, hidden, limit, cursor);
    if (page.items.length || !page.next || round + 1 >= MAX_EMPTY_PAGES) {
      res.json({ items: page.items, next: page.next?.at ?? null, nextId: page.next?.id ?? null });
      return;
    }
    cursor = page.next;
  }
}

async function activityPage(uid: Id, own: boolean, hidden: Awaited<ReturnType<typeof hiddenIds>>, limit: number, cursor: Cursor | null) {
  const at = beforeCursor(cursor);
  const visibleComments = visibleCommentFilter(hidden);
  const [myPosts, myComments, myReviews, reactions] = await Promise.all([
    Post.find({ author: uid, ...(own ? {} : { status: 'visible' }), ...at }).sort(NEWEST).limit(limit).select('title status createdAt').lean(),
    Comment.find({ author: uid, ...(own ? {} : visibleComments), ...at }).sort(NEWEST).limit(limit).select('body post parent status createdAt').populate('post', 'title status author').lean(),
    Review.find({ user: uid, ...(own ? {} : { status: 'visible' }), ...at }).sort(NEWEST).limit(limit).select('rating route status createdAt').populate('route', 'from to').lean(),
    Reaction.find({ user: uid, ...at }).sort(NEWEST).limit(limit).lean(),
  ]);

  const targets = (kind: string) => reactions.filter((r) => r.kind === kind).map((r) => r.target);
  const [likedComments, votedReviews] = await Promise.all([
    Comment.find({ _id: { $in: targets('comment_like') }, ...visibleComments }).select('post').lean(),
    Review.find({ _id: { $in: targets('review_helpful') }, status: 'visible' }).select('route').populate('route', 'from to').lean(),
  ]);
  const likedPosts = await Post.find({ _id: { $in: [...targets('post_like'), ...likedComments.map((c) => c.post)] }, status: 'visible' }).select('title').lean();
  const findPost = (id: unknown) => likedPosts.find((p) => String(p._id) === String(id));

  type Item = { key: string; type: string; at: Date; id: string; status?: string; [k: string]: unknown };
  const items: Item[] = [
    ...myPosts.map((p) => ({ key: `post:${p._id}`, id: String(p._id), type: 'post', at: p.createdAt, status: p.status, post: postRef(p as unknown as PostRef) })),
    ...myComments
      .filter((c) => visiblePostRef(c.post as unknown as PostRef, uid))
      .map((c) => ({ key: `comment:${c._id}`, id: String(c._id), type: 'comment', at: c.createdAt, status: c.status, text: excerpt(c.body, 160), reply: !!c.parent, post: visiblePostRef(c.post as unknown as PostRef, uid) })),
    ...myReviews.map((r) => ({ key: `review:${r._id}`, id: String(r._id), type: 'review', at: r.createdAt, status: r.status, rating: r.rating, route: routeView(r.route as unknown as RouteRef) })),
  ];
  for (const r of reactions) {
    const base = { id: String(r._id), at: r.createdAt };
    if (r.kind === 'post_like' && findPost(r.target)) items.push({ ...base, key: `like:${r._id}`, type: 'like_post', post: postRef(findPost(r.target) as PostRef) });
    if (r.kind === 'comment_like') {
      const c = likedComments.find((x) => String(x._id) === String(r.target));
      if (c && findPost(c.post)) items.push({ ...base, key: `like:${r._id}`, type: 'like_comment', post: postRef(findPost(c.post) as PostRef) });
    }
    if (r.kind === 'review_helpful') {
      const v = votedReviews.find((x) => String(x._id) === String(r.target));
      if (v) items.push({ ...base, key: `helpful:${r._id}`, type: 'helpful', route: routeView(v.route as unknown as RouteRef) });
    }
  }

  // The oldest item of each full source: below the newest of those, a source may still hold unread items.
  const fullSources = [myPosts, myComments, myReviews, reactions].filter((list) => list.length === limit);
  const edges = fullSources.map((list) => ({ at: new Date(list[list.length - 1].createdAt), id: String(list[list.length - 1]._id) }));
  const horizon = edges.length ? edges.reduce((a, b) => (newer(a, b) >= 0 ? a : b)) : null;
  const ready = items.filter((i) => !horizon || newer({ at: new Date(i.at), id: i.id }, horizon) >= 0).sort((a, b) => newer({ at: new Date(b.at), id: b.id }, { at: new Date(a.at), id: a.id }));
  const page = ready.slice(0, limit);
  const last = page[page.length - 1];
  const next: Cursor | null = ready.length > limit ? { at: new Date(last.at), id: last.id } : horizon;
  return { items: page.map(({ status, id: _id, ...i }) => ({ ...i, ...(status && status !== 'visible' && { status }) })), next };
}
