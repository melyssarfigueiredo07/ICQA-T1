// Administradores do Painel de Reps: veem todos os turnos e cadastram os TL, PS e equipes de cada um.
// Lista de LDAPs (o mesmo login da tela de entrada). Vazia = sem separação por turno (o Painel mostra tudo, como antes).
window.PAINEL_ADMINS = [];

// Lista inicial do T1 (aplicada pelo botão no painel do administrador). Vazia no repositório: as pessoas
// são dados internos e ficam só no ZIP enviado ao Grid. Formato: {ldap, papel: "TL" ou "PS", equipes: ["vinicius" ou "harley"]}.
window.PAINEL_LISTA_INICIAL_T1 = [];
