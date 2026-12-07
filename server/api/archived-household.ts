export function archivedHouseholdResponse() {
  return Response.json({ error: "La gestión de hogares compartidos está archivada." }, { status: 410 });
}
