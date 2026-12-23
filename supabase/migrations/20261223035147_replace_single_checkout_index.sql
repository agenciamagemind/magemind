-- Checkout capacity is enforced by the serialized integrity trigger. Retain an
-- index for active-provider lookups without the former single-store restriction.
drop index public.tracking_checkout_per_provider;
create index tracking_active_checkout_per_provider
  on public.tracking_integrations(workspace_id,provider) where connected
    and provider in ('custom','kiwify','hotmart','cartpanda','perfectpay','kirvano','cakto','appmax','yampi');
