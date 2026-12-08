-- Robot en tu PC: qué programa usa cada PC (NV ACCESS o NV Robot). Solo agrega.
-- Las PCs que ya estaban vinculadas usan NV Robot.
ALTER TABLE "robot_pcs" ADD COLUMN "programa" VARCHAR(20) NOT NULL DEFAULT 'nv_robot';
