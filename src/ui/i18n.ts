import { settings, type Language } from '../save/Settings';

/** Lightweight localisation table for menu/HUD strings. Unknown keys fall back to English/key. */
const T: Record<Language, Record<string, string>> = {
  en: {},
  es: {
    Play: 'Jugar', Career: 'Carrera', Teams: 'Equipos', Customize: 'Personalizar', Settings: 'Ajustes', Profile: 'Perfil',
    'Kick-Off': 'Partido rápido', 'Penalty Shootout': 'Tanda de penaltis', 'Free Kick Challenge': 'Reto de faltas', Back: 'Atrás',
    Continue: 'Continuar', Formation: 'Formación', Tactics: 'Tácticas', Squad: 'Plantilla', Quit: 'Salir', 'Quit Match': 'Abandonar',
    Graphics: 'Gráficos', Audio: 'Audio', Controls: 'Controles', Camera: 'Cámara', Language: 'Idioma', Difficulty: 'Dificultad', Gameplay: 'Juego',
    Overview: 'Resumen', Transfers: 'Fichajes', Training: 'Entrenamiento', Fixtures: 'Calendario', League: 'Liga', Objectives: 'Objetivos', Statistics: 'Estadísticas',
    'Half Time': 'Descanso', 'Full Time': 'Final', 'Second Half': 'Segunda parte', Possession: 'Posesión', Shots: 'Tiros', 'On Target': 'A puerta',
    Fouls: 'Faltas', Corners: 'Córners', Offsides: 'Fueras de juego', Passes: 'Pases', 'Pass Accuracy': 'Precisión', Saves: 'Paradas', Cards: 'Tarjetas',
    'Start Match': 'Empezar', Home: 'Local', Away: 'Visitante', 'Half Length': 'Duración', Substitutions: 'Cambios', Save: 'Guardar', Load: 'Cargar',
    'Next Match': 'Siguiente partido', 'Play Match': 'Jugar partido', 'Simulate': 'Simular', Kit: 'Equipación', Stats: 'Estadísticas', Skip: 'Saltar',
  },
  pt: {
    Play: 'Jogar', Career: 'Carreira', Teams: 'Equipes', Customize: 'Personalizar', Settings: 'Configurações', Profile: 'Perfil',
    'Kick-Off': 'Partida rápida', 'Penalty Shootout': 'Disputa de pênaltis', 'Free Kick Challenge': 'Desafio de faltas', Back: 'Voltar',
    Continue: 'Continuar', Formation: 'Formação', Tactics: 'Táticas', Squad: 'Elenco', Quit: 'Sair', 'Quit Match': 'Abandonar',
    Graphics: 'Gráficos', Audio: 'Áudio', Controls: 'Controles', Camera: 'Câmera', Language: 'Idioma', Difficulty: 'Dificuldade', Gameplay: 'Jogabilidade',
    Overview: 'Visão geral', Transfers: 'Transferências', Training: 'Treino', Fixtures: 'Jogos', League: 'Liga', Objectives: 'Objetivos', Statistics: 'Estatísticas',
    'Half Time': 'Intervalo', 'Full Time': 'Fim de jogo', 'Second Half': 'Segundo tempo', Possession: 'Posse', Shots: 'Chutes', 'On Target': 'No alvo',
    Fouls: 'Faltas', Corners: 'Escanteios', Offsides: 'Impedimentos', Passes: 'Passes', 'Pass Accuracy': 'Precisão', Saves: 'Defesas', Cards: 'Cartões',
    'Start Match': 'Começar', Home: 'Casa', Away: 'Fora', 'Half Length': 'Duração', Substitutions: 'Substituições', Save: 'Salvar', Load: 'Carregar',
    'Next Match': 'Próximo jogo', 'Play Match': 'Jogar partida', 'Simulate': 'Simular', Kit: 'Uniforme', Stats: 'Estatísticas', Skip: 'Pular',
  },
  fr: {
    Play: 'Jouer', Career: 'Carrière', Teams: 'Équipes', Customize: 'Personnaliser', Settings: 'Options', Profile: 'Profil',
    'Kick-Off': 'Match rapide', 'Penalty Shootout': 'Tirs au but', 'Free Kick Challenge': 'Défi coups francs', Back: 'Retour',
    Continue: 'Continuer', Formation: 'Formation', Tactics: 'Tactique', Squad: 'Effectif', Quit: 'Quitter', 'Quit Match': 'Abandonner',
    Graphics: 'Graphismes', Audio: 'Audio', Controls: 'Commandes', Camera: 'Caméra', Language: 'Langue', Difficulty: 'Difficulté', Gameplay: 'Jeu',
    Overview: 'Aperçu', Transfers: 'Transferts', Training: 'Entraînement', Fixtures: 'Calendrier', League: 'Championnat', Objectives: 'Objectifs', Statistics: 'Statistiques',
    'Half Time': 'Mi-temps', 'Full Time': 'Fin du match', 'Second Half': 'Seconde période', Possession: 'Possession', Shots: 'Tirs', 'On Target': 'Cadrés',
    Fouls: 'Fautes', Corners: 'Corners', Offsides: 'Hors-jeu', Passes: 'Passes', 'Pass Accuracy': 'Précision', Saves: 'Arrêts', Cards: 'Cartons',
    'Start Match': 'Commencer', Home: 'Domicile', Away: 'Extérieur', 'Half Length': 'Durée', Substitutions: 'Remplacements', Save: 'Sauver', Load: 'Charger',
    'Next Match': 'Match suivant', 'Play Match': 'Jouer le match', 'Simulate': 'Simuler', Kit: 'Maillot', Stats: 'Statistiques', Skip: 'Passer',
  },
};

export function t(key: string): string { return T[settings.data.language]?.[key] ?? key; }
