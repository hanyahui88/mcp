# Keep this policy on a separate operator identity; do not attach it to the application token.
path "transit/keys/mcp-credentials" {
  capabilities = ["read"]
}

path "transit/keys/mcp-credentials/rotate" {
  capabilities = ["update"]
}
