-- BE-06：平台管理员授权、工具发布单活跃版本和不可变快照保护。
CREATE TABLE platform_admins (
  user_id uuid PRIMARY KEY,
  granted_by uuid,
  status varchar(24) NOT NULL DEFAULT 'active',
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT platform_admins_status_check CHECK (status IN ('active','revoked')),
  CONSTRAINT platform_admins_revocation_check CHECK (
    (status='active' AND revoked_at IS NULL) OR (status='revoked' AND revoked_at IS NOT NULL)
  )
);
--> statement-breakpoint
COMMENT ON TABLE platform_admins IS '平台管理员授权清单；只允许受控运维角色授予或撤销，应用角色只能读取本人记录。';
--> statement-breakpoint
COMMENT ON COLUMN platform_admins.user_id IS '平台管理员用户标识；UUID 主键；仅由受控运维流程写入。';
--> statement-breakpoint
COMMENT ON COLUMN platform_admins.granted_by IS '授予管理员权限的操作者用户标识；UUID；系统初始化授权时可为空。';
--> statement-breakpoint
COMMENT ON COLUMN platform_admins.status IS '管理员授权状态；active / revoked；默认 active。';
--> statement-breakpoint
COMMENT ON COLUMN platform_admins.granted_at IS '管理员权限授予时间；带时区时间戳；UTC。';
--> statement-breakpoint
COMMENT ON COLUMN platform_admins.revoked_at IS '管理员权限撤销时间；带时区时间戳；active 状态时为空。';
--> statement-breakpoint
ALTER TABLE platform_admins ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE platform_admins FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY platform_admins_self_read ON platform_admins FOR SELECT
  USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid);
--> statement-breakpoint
COMMENT ON POLICY platform_admins_self_read ON platform_admins IS '应用层仅能在可信用户事务上下文中读取自己的平台管理员授权状态。';
--> statement-breakpoint
-- 平台工具写入需要当前事务用户同时存在 active 平台管理员授权记录。
CREATE POLICY tools_platform_admin_write ON tools FOR ALL
  USING (
    owner_scope='platform'
    AND EXISTS (
      SELECT 1 FROM platform_admins pa
      WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
        AND pa.status='active'
    )
  )
  WITH CHECK (
    owner_scope='platform'
    AND EXISTS (
      SELECT 1 FROM platform_admins pa
      WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
        AND pa.status='active'
    )
  );
--> statement-breakpoint
-- 普通租户只能读取已发布的平台工具；平台管理员上下文仍可通过管理员写策略读取 Draft。
DROP POLICY tools_platform_read ON tools;
--> statement-breakpoint
CREATE POLICY tools_platform_read ON tools FOR SELECT USING (
  owner_scope='platform' AND status='published'
);
--> statement-breakpoint
COMMENT ON POLICY tools_platform_read ON tools IS '普通租户仅可读取已发布的平台公共工具；Draft 仅平台管理员可见。';
--> statement-breakpoint
-- namespace 标识本身公开；独立保留表确保租户无法抢占尚未发布的平台 Draft namespace。
CREATE TABLE platform_tool_namespaces (
  namespace varchar(100) PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
COMMENT ON TABLE platform_tool_namespaces IS '平台保留命名空间清单；命名空间标识公开，写入仅限平台管理员。';
--> statement-breakpoint
COMMENT ON COLUMN platform_tool_namespaces.namespace IS '平台保留命名空间；最多 100 个字符；登记后不自动释放。';
--> statement-breakpoint
COMMENT ON COLUMN platform_tool_namespaces.created_at IS '命名空间首次保留时间；带时区时间戳；UTC。';
--> statement-breakpoint
INSERT INTO platform_tool_namespaces(namespace)
  SELECT DISTINCT namespace FROM tools WHERE owner_scope='platform'
  ON CONFLICT (namespace) DO NOTHING;
--> statement-breakpoint
ALTER TABLE platform_tool_namespaces ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE platform_tool_namespaces FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY platform_tool_namespaces_public_read ON platform_tool_namespaces
  FOR SELECT USING (true);
--> statement-breakpoint
CREATE POLICY platform_tool_namespaces_admin_write ON platform_tool_namespaces
  FOR ALL
  USING (EXISTS (
    SELECT 1 FROM platform_admins pa
    WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
      AND pa.status='active'
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM platform_admins pa
    WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
      AND pa.status='active'
  ));
--> statement-breakpoint
CREATE POLICY tool_versions_platform_admin_write ON tool_versions FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM tools t
      WHERE t.id=tool_versions.tool_id AND t.owner_scope='platform'
    )
    AND EXISTS (
      SELECT 1 FROM platform_admins pa
      WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
        AND pa.status='active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM tools t
      WHERE t.id=tool_versions.tool_id AND t.owner_scope='platform'
    )
    AND EXISTS (
      SELECT 1 FROM platform_admins pa
      WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
        AND pa.status='active'
    )
  );
--> statement-breakpoint
CREATE POLICY tool_publications_platform_admin_write ON tool_publications FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM tools t
      WHERE t.id=tool_publications.tool_id AND t.owner_scope='platform'
    )
    AND EXISTS (
      SELECT 1 FROM platform_admins pa
      WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
        AND pa.status='active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM tools t
      WHERE t.id=tool_publications.tool_id AND t.owner_scope='platform'
    )
    AND EXISTS (
      SELECT 1 FROM platform_admins pa
      WHERE pa.user_id = NULLIF(current_setting('app.current_platform_admin_id', true), '')::uuid
        AND pa.status='active'
    )
  );
--> statement-breakpoint
-- 普通租户只读取当前已发布的平台版本与发布记录；平台管理员仍可读取完整历史。
DROP POLICY tool_versions_visible ON tool_versions;
--> statement-breakpoint
CREATE POLICY tool_versions_visible ON tool_versions FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM tools t
    WHERE t.id=tool_versions.tool_id
      AND (
        (t.owner_scope='tenant' AND t.tenant_id=NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
        OR (
          t.owner_scope='platform' AND t.status='published'
          AND EXISTS (
            SELECT 1 FROM tool_publications p
            WHERE p.tool_version_id=tool_versions.id AND p.revoked_at IS NULL
          )
        )
      )
  )
);
--> statement-breakpoint
DROP POLICY tool_publications_visible ON tool_publications;
--> statement-breakpoint
CREATE POLICY tool_publications_visible ON tool_publications FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM tools t
    WHERE t.id=tool_publications.tool_id
      AND (
        (t.owner_scope='tenant' AND t.tenant_id=NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
        OR (t.owner_scope='platform' AND t.status='published' AND tool_publications.revoked_at IS NULL)
      )
  )
);
--> statement-breakpoint
-- 同一工具仅允许一个未撤销发布；历史发布可再次发布为新的记录。
DROP INDEX tool_publications_tool_version_uidx;
--> statement-breakpoint
-- 兼容历史重复发布：保留每个工具最近的一条 active 记录，其余标记为撤销。
WITH ranked_publications AS (
  SELECT id, row_number() OVER (PARTITION BY tool_id ORDER BY published_at DESC, id DESC) AS position
  FROM tool_publications
  WHERE revoked_at IS NULL
)
UPDATE tool_publications publication
SET revoked_at = now()
FROM ranked_publications ranked
WHERE publication.id = ranked.id AND ranked.position > 1;
--> statement-breakpoint
CREATE UNIQUE INDEX tool_publications_one_active_per_tool_uidx
  ON tool_publications(tool_id) WHERE revoked_at IS NULL;
--> statement-breakpoint
-- 平台 namespace 一经登记即全平台保留；租户不能占用，旧 namespace 不自动释放。
CREATE FUNCTION enforce_tool_namespace_scope() RETURNS trigger
LANGUAGE plpgsql AS $be06$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.namespace, 0));
  IF NEW.owner_scope='platform' THEN
    INSERT INTO platform_tool_namespaces(namespace) VALUES (NEW.namespace)
      ON CONFLICT (namespace) DO NOTHING;
  ELSIF EXISTS (
    SELECT 1 FROM platform_tool_namespaces reserved WHERE reserved.namespace=NEW.namespace
  ) THEN
    RAISE EXCEPTION 'Tool namespace is reserved by platform'
      USING ERRCODE='23505', CONSTRAINT='tools_namespace_scope_uidx';
  END IF;
  RETURN NEW;
END;
$be06$;
--> statement-breakpoint
CREATE TRIGGER tools_namespace_scope_guard
  BEFORE INSERT OR UPDATE OF owner_scope, namespace ON tools
  FOR EACH ROW EXECUTE FUNCTION enforce_tool_namespace_scope();
--> statement-breakpoint
-- Tool Version 是不可变快照；修订必须追加新版本，不允许 UPDATE/DELETE。
CREATE FUNCTION reject_tool_version_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Tool versions are immutable; create a new version instead'
    USING ERRCODE='55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tool_versions_immutable_guard
  BEFORE UPDATE OR DELETE ON tool_versions
  FOR EACH ROW EXECUTE FUNCTION reject_tool_version_mutation();
--> statement-breakpoint
-- 发布历史只允许填入 revoked_at；其余字段永久不可变，发布记录不可删除。
CREATE FUNCTION protect_tool_publication_history() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Tool publication history cannot be deleted' USING ERRCODE='55000';
  END IF;
  IF ROW(NEW.id, NEW.tool_id, NEW.tool_version_id, NEW.published_by, NEW.published_at)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.tool_id, OLD.tool_version_id, OLD.published_by, OLD.published_at) THEN
    RAISE EXCEPTION 'Tool publication history is immutable' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tool_publications_history_guard
  BEFORE UPDATE OR DELETE ON tool_publications
  FOR EACH ROW EXECUTE FUNCTION protect_tool_publication_history();
