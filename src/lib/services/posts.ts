import { unstable_cache, revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { CustomError, NotFoundError } from "@/lib/errors";
import { buildPostWhere } from "@/lib/search";
import { deletePostImage, uploadPostImage } from "@/lib/storage";
import { decideModeration, moderatePost } from "@/lib/moderation";
import type { PostImageFile } from "@/lib/route-utils";
import type { NewPostBody, UpdatePostBody } from "@/lib/validation";
import type { AdminPost, AdminStatus, DraftPost, HomePost, OrderTypes, PublishedPost, SortTypes } from "@/lib/types";

type PostOrderBy = Prisma.PostsOrderByWithRelationInput;

/** Number of posts shown per page (feed and search). */
export const POSTS_PER_PAGE = 9;

/** Number of posts shown per page on /tags/[tag]. */
export const TAG_PAGE_SIZE = 10;

const likesOrderBy = (order: OrderTypes): PostOrderBy => ({ Likes: { _count: order } });
const dateOrderBy = (order: OrderTypes): PostOrderBy => ({ updatedAt: order });

/** Shared `where` for the public search findMany and its count. */
const searchPostWhere = (q: string): Prisma.PostsWhereInput => ({
  status: "PUBLISHED",
  ...buildPostWhere(q),
});

/** Shared `where` for the tag page findMany and its count. */
const tagWhere = (tag: string): Prisma.PostsWhereInput => ({
  status: "PUBLISHED",
  tags: { has: tag.trim().toLowerCase() },
});

/** POST /v1/post — create a post (optionally with an uploaded image). */
export async function createPost(
  authorId: string,
  body: NewPostBody,
  image: PostImageFile | null
): Promise<DraftPost> {
  const { title, description, status, tags } = body;

  const uploadedImage = image ? await uploadPostImage(image) : null;
  try {
    const newPost = await prisma.posts.create({
      data: {
        title,
        description,
        authorId,
        imageUrl: uploadedImage?.publicUrl ?? null,
        status,
        tags,
      },
    });
    revalidateTag("posts", { expire: 0 });
    revalidateTag("user-posts", { expire: 0 });
    return {
      ...newPost,
      updatedAt: newPost.updatedAt.toISOString(),
    };
  } catch (error) {
    if (uploadedImage) {
      await deletePostImage(uploadedImage.publicUrl).catch(() => undefined);
    }
    throw error;
  }
}

/** PUT /v1/posts/:id — edit a post owned by the current user. */
export async function editPost(
  authorId: string,
  id: string,
  body: UpdatePostBody,
  image: PostImageFile | null
): Promise<DraftPost> {
  const { title, description, status, tags } = body;

  const existingPost = await prisma.posts.findUnique({
    where: { id, authorId },
    select: { imageUrl: true },
  });
  if (!existingPost) {
    throw new NotFoundError("Post not found or it does not belong to the user");
  }

  const uploadedImage = image ? await uploadPostImage(image) : null;

  try {
    const post = await prisma.posts.update({
      where: { id, authorId },
      data: {
        ...(title !== undefined && { title }),
        ...(description !== undefined && { description }),
        ...(uploadedImage && { imageUrl: uploadedImage.publicUrl }),
        ...(status !== undefined && { status }),
        ...(tags !== undefined && { tags }),
      },
    });

    if (uploadedImage && existingPost.imageUrl) {
      await deletePostImage(existingPost.imageUrl).catch(() => undefined);
    }

    revalidateTag("posts", { expire: 0 });
    revalidateTag("user-posts", { expire: 0 });
    return {
      ...post,
      updatedAt: post.updatedAt.toISOString(),
    };
  } catch (error) {
    if (uploadedImage) {
      await deletePostImage(uploadedImage.publicUrl).catch(() => undefined);
    }
    throw error;
  }
}

/** GET /v1/posts — paginated published feed (9 per page). */
export const getAllPosts = unstable_cache<
  (options: { page: number; order: OrderTypes; sort_by: SortTypes }) => Promise<HomePost[]>
>(
  async (options: {
    page: number;
    order: OrderTypes;
    sort_by: SortTypes;
  }): Promise<HomePost[]> => {
    const page = options.page || 1;
    const limit = POSTS_PER_PAGE;
    const offset = (page - 1) * limit;
    const orderBy = options.sort_by === "updatedAt" ? dateOrderBy(options.order) : likesOrderBy(options.order);

    const posts = await prisma.posts.findMany({
      where: {
        status: "PUBLISHED",
      },
      skip: offset,
      take: limit,
      orderBy,
      select: {
        id: true,
        title: true,
        description: true,
        tags: true,
        status: true,
        imageUrl: true,
        author: {
          select: {
            username: true,
            email: true,
          },
        },
        Likes: {
          select: {
            userId: true,
            postId: true,
          },
        },
        updatedAt: true,
      },
    });

    return posts.map((post) => ({ ...post, updatedAt: post.updatedAt.toISOString() }));
  },
  ["posts-feed"],
  { revalidate: 60, tags: ["posts"] }
);

/** Total number of published posts (used to compute the feed's page count). */
export const countPublishedPosts = unstable_cache(
  async (): Promise<number> => prisma.posts.count({ where: { status: "PUBLISHED" } }),
  ["posts-count"],
  { revalidate: 60, tags: ["posts"] }
);

/** GET /v1/posts/:id — one published post (or null). */
export const getSingleHomePost = unstable_cache<
  (id: string) => Promise<HomePost | null>
>(
  async (id: string): Promise<HomePost | null> => {

    const post = await prisma.posts.findUnique({
      where: {
        id,
        status: "PUBLISHED",
      },
      select: {
        id: true,
        title: true,
        description: true,
        tags: true,
        status: true,
        imageUrl: true,
        author: {
          select: {
            username: true,
            email: true,
          },
        },
        Likes: {
          select: {
            userId: true,
            postId: true,
          },
        },
        updatedAt: true,
      },
    });

    if (!post) return null;
    return { ...post, updatedAt: post.updatedAt.toISOString() };
  },
  ["post-single"],
  { revalidate: 60, tags: ["posts"] }
);

/**
 * GET /v1/search/posts — search published posts by title, description or tag
 * (see `buildPostWhere` for the `#tag` syntax). Paginates only when `page` is
 * provided (so the /v1 API keeps returning every match); the home feed always
 * passes a page.
 */
export const searchPublicPosts = unstable_cache<
  (options: { q: string; order: OrderTypes; sort_by: SortTypes; page?: number }) => Promise<HomePost[]>
>(
  async (options: {
    q: string;
    order: OrderTypes;
    sort_by: SortTypes;
    page?: number;
  }): Promise<HomePost[]> => {
    const q = String(options.q || "").trim();
    if (!q) {
      throw new CustomError(400, "SEARCH_QUERY_REQUIRED", "Search query is required");
    }
    const orderBy = options.sort_by === "likes" ? likesOrderBy(options.order) : dateOrderBy(options.order);

    const paginate = Number.isFinite(options.page);
    const offset = paginate ? Math.max((options.page as number) - 1, 0) * POSTS_PER_PAGE : 0;

    const posts = await prisma.posts.findMany({
      where: searchPostWhere(q),
      ...(paginate ? { skip: offset, take: POSTS_PER_PAGE } : {}),
      orderBy,
      select: {
        id: true,
        title: true,
        description: true,
        tags: true,
        status: true,
        updatedAt: true,
        imageUrl: true,
        Likes: true,
        author: {
          select: {
            username: true,
            email: true,
          },
        },
      },
    });

    return posts.map((post) => ({
      ...post,
      updatedAt: post.updatedAt.toISOString(),
      Likes: post.Likes.map((like) => ({ userId: like.userId, postId: like.postId })),
    }));
  },
  ["posts-search"],
  { revalidate: 60, tags: ["posts"] }
);

/** Total published posts matching a title search (for the page count). */
export const countSearchPublicPosts = unstable_cache(
  async (q: string): Promise<number> => {
    const query = String(q || "").trim();
    if (!query) return 0;
    return prisma.posts.count({
      where: searchPostWhere(query),
    });
  },
  ["posts-search-count"],
  { revalidate: 60, tags: ["posts"] }
);

/** GET /v1/user/posts/unpublished — current user's DRAFT/PENDING/REJECTED posts. */
export const userUnPublishedPosts = unstable_cache<
  (authorId: string, page?: number) => Promise<DraftPost[]>
>(
  async (authorId: string, page?: number): Promise<DraftPost[]> => {
    const paginate = Number.isFinite(page);
    const offset = paginate ? Math.max((page as number) - 1, 0) * POSTS_PER_PAGE : 0;

    const posts = await prisma.posts.findMany({
      where: {
        authorId: authorId,
        status: {
          in: ["DRAFT", "PENDING", "REJECTED"],
        },
      },
      ...(paginate ? { skip: offset, take: POSTS_PER_PAGE } : {}),
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        title: true,
        description: true,
        tags: true,
        updatedAt: true,
        status: true,
        Likes: {
          select: {
            userId: true,
            postId: true,
          },
        },
        imageUrl: true,
      },
    });

    return posts.map((post) => ({ ...post, updatedAt: post.updatedAt.toISOString() }));
  },
  ["user-drafts"],
  { revalidate: 30, tags: ["user-posts"] }
);

/** Total DRAFT/PENDING/REJECTED posts for a user (for the page count). */
export const countUserUnPublishedPosts = unstable_cache(
  async (authorId: string): Promise<number> =>
    prisma.posts.count({
      where: {
        authorId: authorId,
        status: { in: ["DRAFT", "PENDING", "REJECTED"] },
      },
    }),
  ["user-drafts-count"],
  { revalidate: 30, tags: ["user-posts"] }
);

/** Search the current user's DRAFT/PENDING/REJECTED posts by title (paginated). */
export const searchUserUnPublishedPosts = unstable_cache<
  (authorId: string, options: { q: string; page?: number }) => Promise<DraftPost[]>
>(
  async (authorId: string, options: { q: string; page?: number }): Promise<DraftPost[]> => {
    const q = String(options.q || "").trim();
    if (!q) {
      throw new CustomError(400, "SEARCH_QUERY_REQUIRED", "Search query is required");
    }

    const paginate = Number.isFinite(options.page);
    const offset = paginate ? Math.max((options.page as number) - 1, 0) * POSTS_PER_PAGE : 0;

    const posts = await prisma.posts.findMany({
      where: {
        authorId: authorId,
        title: { contains: q, mode: "insensitive" },
        status: { in: ["DRAFT", "PENDING", "REJECTED"] },
      },
      ...(paginate ? { skip: offset, take: POSTS_PER_PAGE } : {}),
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        title: true,
        description: true,
        tags: true,
        updatedAt: true,
        status: true,
        Likes: {
          select: {
            userId: true,
            postId: true,
          },
        },
        imageUrl: true,
      },
    });

    return posts.map((post) => ({ ...post, updatedAt: post.updatedAt.toISOString() }));
  },
  ["user-drafts-search"],
  { revalidate: 30, tags: ["user-posts"] }
);

/** Total matching DRAFT/PENDING/REJECTED posts for a user (for the page count). */
export const countSearchUserUnPublishedPosts = unstable_cache(
  async (authorId: string, q: string): Promise<number> => {
    const query = String(q || "").trim();
    if (!query) return 0;
    return prisma.posts.count({
      where: {
        authorId: authorId,
        title: { contains: query, mode: "insensitive" },
        status: { in: ["DRAFT", "PENDING", "REJECTED"] },
      },
    });
  },
  ["user-drafts-search-count"],
  { revalidate: 30, tags: ["user-posts"] }
);

/** GET /v1/user/posts/published — current user's published posts. */
export const userPublishedPosts = unstable_cache<
  (
    authorId: string,
    options: { order: OrderTypes; sort_by: SortTypes; page?: number }
  ) => Promise<PublishedPost[]>
>(
  async (
    authorId: string,
    options: { order: OrderTypes; sort_by: SortTypes; page?: number }
  ): Promise<PublishedPost[]> => {
    const orderBy = options.sort_by === "updatedAt" ? dateOrderBy(options.order) : likesOrderBy(options.order);

    const paginate = Number.isFinite(options.page);
    const offset = paginate ? Math.max((options.page as number) - 1, 0) * POSTS_PER_PAGE : 0;

    const posts = await prisma.posts.findMany({
      where: {
        authorId: authorId,
        status: "PUBLISHED",
      },
      ...(paginate ? { skip: offset, take: POSTS_PER_PAGE } : {}),
      orderBy,
      select: {
        id: true,
        title: true,
        description: true,
        tags: true,
        status: true,
        updatedAt: true,
        imageUrl: true,
        Likes: true,
      },
    });

    return posts.map((post) => ({
      ...post,
      updatedAt: post.updatedAt.toISOString(),
      Likes: post.Likes.map((like) => ({ userId: like.userId, postId: like.postId })),
    }));
  },
  ["user-published"],
  { revalidate: 60, tags: ["user-posts", "posts"] }
);

/** Total published posts for a user (for the page count). */
export const countUserPublishedPosts = unstable_cache(
  async (authorId: string): Promise<number> =>
    prisma.posts.count({ where: { authorId: authorId, status: "PUBLISHED" } }),
  ["user-published-count"],
  { revalidate: 60, tags: ["user-posts", "posts"] }
);

/** GET /v1/user/search/posts — title search within the user's published posts. */
export const searchUserPosts = unstable_cache<
  (
    authorId: string,
    options: { q: string; order: OrderTypes; sort_by: SortTypes; page?: number }
  ) => Promise<PublishedPost[]>
>(
  async (
    authorId: string,
    options: { q: string; order: OrderTypes; sort_by: SortTypes; page?: number }
  ): Promise<PublishedPost[]> => {
    const q = String(options.q || "").trim();
    if (!q) {
      throw new CustomError(400, "SEARCH_QUERY_REQUIRED", "Search query is required");
    }
    const orderBy = options.sort_by === "updatedAt" ? dateOrderBy(options.order) : likesOrderBy(options.order);

    const paginate = Number.isFinite(options.page);
    const offset = paginate ? Math.max((options.page as number) - 1, 0) * POSTS_PER_PAGE : 0;

    const posts = await prisma.posts.findMany({
      where: {
        authorId: authorId,
        title: {
          contains: q,
          mode: "insensitive",
        },
        status: "PUBLISHED",
      },
      ...(paginate ? { skip: offset, take: POSTS_PER_PAGE } : {}),
      orderBy,
      select: {
        id: true,
        title: true,
        description: true,
        tags: true,
        status: true,
        updatedAt: true,
        imageUrl: true,
        Likes: true,
      },
    });

    return posts.map((post) => ({
      ...post,
      updatedAt: post.updatedAt.toISOString(),
      Likes: post.Likes.map((like) => ({ userId: like.userId, postId: like.postId })),
    }));
  },
  ["user-search"],
  { revalidate: 60, tags: ["user-posts", "posts"] }
);

/** Total user posts matching a title search (for the page count). */
export const countSearchUserPosts = unstable_cache(
  async (authorId: string, q: string): Promise<number> => {
    const query = String(q || "").trim();
    if (!query) return 0;
    return prisma.posts.count({
      where: {
        authorId: authorId,
        title: { contains: query, mode: "insensitive" },
        status: "PUBLISHED",
      },
    });
  },
  ["user-search-count"],
  { revalidate: 60, tags: ["user-posts", "posts"] }
);

/** DELETE /v1/admin/posts/:id — admin deletes any post (likes first). */
export async function deletePostAdmin(id: string): Promise<{ message: string }> {

  const existingPost = await prisma.posts.findUnique({
    where: {
      id,
    },
  });
  if (!existingPost) {
    throw new NotFoundError("Post not found");
  }

  // convert this to transactions
  await prisma.likes.deleteMany({
    where: {
      postId: id,
    },
  });

  await prisma.posts.delete({
    where: {
      id,
    },
  });

  // Remove the stored image after the row is gone; a failed unlink must not
  // fail the request, but it should be visible in the logs.
  await deletePostImage(existingPost.imageUrl).catch((error) => {
    console.error("Failed to delete post image from disk", error);
  });

  revalidateTag("posts", { expire: 0 });
  revalidateTag("user-posts", { expire: 0 });
  revalidateTag("admin-posts", { expire: 0 });
  return { message: "Post deleted successfully" };
}

/** DELETE /v1/post/:id — user deletes their own post. */
export async function deletePostUser(authorId: string, id: string): Promise<{ message: string }> {

  const existingPost = await prisma.posts.findUnique({
    where: {
      id,
      authorId,
    },
  });
  if (!existingPost) {
    throw new NotFoundError("Post not found or it does not belong to the user");
  }

  await prisma.likes.deleteMany({
    where: {
      postId: id,
    },
  });

  await prisma.posts.delete({
    where: {
      id,
      authorId,
    },
  });

  await deletePostImage(existingPost.imageUrl).catch((error) => {
    console.error("Failed to delete post image from disk", error);
  });

  revalidateTag("posts", { expire: 0 });
  revalidateTag("user-posts", { expire: 0 });
  return { message: "Post deleted successfully" };
}

/** POST /v1/posts/:id/like — like a published post once. */
export async function likePost(userId: string, id: string): Promise<{ message: string }> {

  const validPost = await prisma.posts.findUnique({
    where: {
      id,
      status: "PUBLISHED",
    },
  });
  if (!validPost) {
    throw new NotFoundError("Post not found or not published");
  }
  const existingLike = await prisma.likes.findUnique({
    where: {
      userId_postId: {
        userId,
        postId: id,
      },
    },
  });
  if (existingLike) {
    throw new CustomError(400, "ALREADY_LIKED", "You have already liked this post");
  }
  await prisma.likes.create({
    data: {
      postId: id,
      userId,
    },
  });
  revalidateTag("posts", { expire: 0 });
  revalidateTag("user-posts", { expire: 0 });
  return { message: "Post liked successfully" };
}

/** DELETE /v1/posts/:id/dislike — remove the current user's like. */
export async function dislikePost(userId: string, id: string): Promise<{ message: string }> {

  const validPost = await prisma.posts.findUnique({
    where: {
      id,
      status: "PUBLISHED",
    },
  });
  if (!validPost) {
    throw new NotFoundError("Post not found or not published");
  }
  const existingLike = await prisma.likes.findUnique({
    where: {
      userId_postId: {
        userId,
        postId: id,
      },
    },
  });
  if (!existingLike) {
    throw new CustomError(400, "NOT_LIKED", "You have not liked this post yet");
  }
  await prisma.likes.delete({
    where: {
      userId_postId: {
        userId,
        postId: id,
      },
    },
  });
  revalidateTag("posts", { expire: 0 });
  revalidateTag("user-posts", { expire: 0 });
  return { message: "Post disliked successfully" };
}

/**
 * Auto-moderate a just-submitted post.
 *
 * Returns the post unchanged when the verdict is inconclusive, so failures and
 * low-confidence results stay in the admin queue. Never throws: moderation must
 * not turn a successful submission into a 500.
 */
export async function moderatePendingPost(post: DraftPost): Promise<DraftPost> {
  if (post.status !== "PENDING") return post;

  try {
    const result = await moderatePost({
      title: post.title,
      description: post.description,
      tags: post.tags,
      imageUrl: post.imageUrl ?? null,
    });
    const status = decideModeration(result);
    console.info(
      `[moderation] post=${post.id} verdict=${result.verdict} confidence=${result.confidence.toFixed(2)} -> ${status ?? "PENDING"} (${result.reason})`
    );
    if (!status) return post;

    // Only touch the post while it is still awaiting review, so an admin who
    // acted in the meantime is never overwritten.
    const { count } = await prisma.posts.updateMany({
      where: { id: post.id, status: "PENDING" },
      data: { status },
    });
    if (count === 0) return post;

    revalidateTag("posts", { expire: 0 });
    revalidateTag("user-posts", { expire: 0 });
    revalidateTag("admin-posts", { expire: 0 });
    return { ...post, status };
  } catch (error) {
    console.error(`[moderation] post=${post.id} failed`, error);
    return post;
  }
}

/** PUT /v1/admin/posts/:id/status — approve / reject a post. */
export async function editPostStatusAdmin(id: string, status: AdminStatus): Promise<{ message: string }> {

  if (!["PUBLISHED", "REJECTED"].includes(status)) {
    throw new CustomError(400, "INVALID_STATUS", "Invalid admin post status");
  }

  await prisma.posts.update({
    where: {
      id,
    },
    data: {
      status,
    },
  });

  revalidateTag("posts", { expire: 0 });
  revalidateTag("user-posts", { expire: 0 });
  revalidateTag("admin-posts", { expire: 0 });
  return { message: "Post status updated successfully" };
}

/** GET /v1/admin/posts/pending — all posts awaiting moderation. */
export const getPendingPostsAdmin = unstable_cache<
  () => Promise<AdminPost[]>
>(
  async (): Promise<AdminPost[]> => {
    const pendingPosts = await prisma.posts.findMany({
      where: {
        status: "PENDING",
      },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        title: true,
        description: true,
        tags: true,
        status: true,
        updatedAt: true,
        imageUrl: true,
        author: {
          select: {
            id: true,
            username: true,
            email: true,
          },
        },
        Likes: {
          select: {
            userId: true,
            postId: true,
          },
        },
      },
    });

    return pendingPosts.map((post) => ({ ...post, updatedAt: post.updatedAt.toISOString() }));
  },
  ["admin-pending"],
  { revalidate: 30, tags: ["admin-posts", "posts"] }
);

/**
 * GET /tags/[tag] — published posts carrying an exact tag, newest first.
 * Paginates only when `page` is provided.
 */
export const getPostsByTag = unstable_cache<
  (tag: string, page?: number) => Promise<HomePost[]>
>(
  async (tag: string, page?: number): Promise<HomePost[]> => {
    const paginate = Number.isFinite(page);
    const offset = paginate ? Math.max((page as number) - 1, 0) * TAG_PAGE_SIZE : 0;

    const posts = await prisma.posts.findMany({
      where: tagWhere(tag),
      ...(paginate ? { skip: offset, take: TAG_PAGE_SIZE } : {}),
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        title: true,
        description: true,
        tags: true,
        status: true,
        updatedAt: true,
        imageUrl: true,
        author: {
          select: {
            username: true,
            email: true,
          },
        },
        Likes: {
          select: {
            userId: true,
            postId: true,
          },
        },
      },
    });

    return posts.map((post) => ({ ...post, updatedAt: post.updatedAt.toISOString() }));
  },
  ["posts-by-tag"],
  { revalidate: 60, tags: ["posts"] }
);

/** Total published posts carrying an exact tag (same `where` as getPostsByTag). */
export const countPostsByTag = unstable_cache(
  async (tag: string): Promise<number> => prisma.posts.count({ where: tagWhere(tag) }),
  ["posts-by-tag-count"],
  { revalidate: 60, tags: ["posts"] }
);
