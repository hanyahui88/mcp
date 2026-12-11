# Attach only to the Web/Worker application token. Replace the mount/key path if configured differently.
path "transit/keys/mcp-credentials" {
  capabilities = ["read"]
}

path "transit/encrypt/mcp-credentials" {
  capabilities = ["update"]
}

path "transit/decrypt/mcp-credentials" {
  capabilities = ["update"]
}

path "transit/rewrap/mcp-credentials" {
  capabilities = ["update"]
}
