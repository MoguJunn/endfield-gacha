export default function UserDirectoryPager({ directory }) {
  if (!directory) return null;
  const { total, page, limit, loading, error, update, reload } = directory;
  const pages = Math.max(1, Math.ceil(total / limit));
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {loading ? <span role="status">正在查询用户目录…</span> : error ? (
        <div role="alert">{error} <button type="button" className="underline" onClick={reload}>重试</button></div>
      ) : (
        <>
          <button type="button" className="underline disabled:no-underline disabled:opacity-50" disabled={page <= 1} onClick={() => update({ page: page - 1 })}>上一页</button>
          <span>第 {page} / {pages} 页 · 共 {total} 人</span>
          <button type="button" className="underline disabled:no-underline disabled:opacity-50" disabled={page >= pages} onClick={() => update({ page: page + 1 })}>下一页</button>
        </>
      )}
    </div>
  );
}
